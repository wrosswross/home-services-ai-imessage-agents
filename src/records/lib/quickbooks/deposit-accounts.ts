import "server-only";

import { prisma } from "@/records/lib/prisma";
import { saveQboItem } from "@/records/lib/quickbooks/entities";
import type { DepositAccountRole } from "@/records/lib/quickbooks/deposit-plan";
import {
  createQboAccount,
  findQboAccountsByName,
  type QboAccountRow,
} from "@/records/lib/quickbooks/deposit-transactions";
import { matchItem, normalizeName } from "@/records/lib/quickbooks/match";
import { itemCreateBody } from "@/records/lib/quickbooks/payloads";
import { isPermanent } from "@/records/lib/quickbooks/push-records";
import { findOrReactivateItem } from "@/records/lib/quickbooks/reactivate-item";
import { loadRequestIds } from "@/records/lib/quickbooks/request-ids";
import { once, takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import { QboApiError } from "@/records/lib/quickbooks/api";

/**
 * The accounts a deposit posts to besides the bank (the bookkeeper may
 * rename or repoint them later). Each is kept on the
 * connection, so an owner or bookkeeper can point a role at their own
 * account by setting its column; Village only fills an empty one. An empty
 * column is filled with the account of that name, or a new one the first
 * time a deposit needs it. New accounts carry only their detail type
 * (AccountSubType), which sets the account type:
 *
 * | Role                    | Name                    | Detail type           |
 * | Stripe fees             | Stripe fees             | BankCharges (Expense) |
 * | Village fees            | Village fees            | BankCharges (Expense) |
 * | Refunds clearing        | Refunds clearing        | OtherCurrentAssets    |
 * | Disputed payments       | Disputed payments       | BadDebts (Expense)    |
 * | Card payments to check  | Card payments to check  | OtherCurrentAssets    |
 * | Stripe balance clearing | Stripe balance clearing | OtherCurrentAssets    |
 *
 * Refunds clearing is an Other Current Asset because a refund receipt pays
 * out of it (QuickBooks takes a bank or other current asset there).
 */

export const DEPOSIT_ACCOUNTS: Record<
  DepositAccountRole,
  {
    name: string;
    subType: string;
    column:
      | "stripeFeesAccountId"
      | "villageFeesAccountId"
      | "refundsClearingAccountId"
      | "disputesAccountId"
      | "cardPaymentsToCheckAccountId"
      | "stripeBalanceClearingAccountId";
  }
> = {
  stripe_fees: { name: "Stripe fees", subType: "BankCharges", column: "stripeFeesAccountId" },
  village_fees: { name: "Village fees", subType: "BankCharges", column: "villageFeesAccountId" },
  refunds_clearing: {
    name: "Refunds clearing",
    subType: "OtherCurrentAssets",
    column: "refundsClearingAccountId",
  },
  disputes: { name: "Disputed payments", subType: "BadDebts", column: "disputesAccountId" },
  card_payments_to_check: {
    name: "Card payments to check",
    subType: "OtherCurrentAssets",
    column: "cardPaymentsToCheckAccountId",
  },
  stripe_balance_clearing: {
    name: "Stripe balance clearing",
    subType: "OtherCurrentAssets",
    column: "stripeBalanceClearingAccountId",
  },
};

export const REFUND_ITEM_NAME = "Refunds";

export type KnownAccounts = Partial<Record<DepositAccountRole, string>>;

export type EnsureResult =
  | { state: "ok"; id: string }
  | { state: "more" }
  /** The account of that name is turned off in QuickBooks. */
  | { state: "off"; name: string }
  | { state: "failed"; err: QboApiError };

export type AccountLookups = { accounts: () => Promise<QboAccountRow[]> };

export function accountLookups(connectionId: string): AccountLookups {
  return {
    accounts: once(() =>
      findQboAccountsByName(
        connectionId,
        Object.values(DEPOSIT_ACCOUNTS).map((spec) => spec.name),
      ),
    ),
  };
}

/** The account id for a role: the connection's, the one of that name, or a new one. */
export async function ensureDepositAccount(
  ctx: SyncContext,
  lookups: AccountLookups,
  known: KnownAccounts,
  role: DepositAccountRole,
): Promise<EnsureResult> {
  const existing = known[role];
  if (existing) return { state: "ok", id: existing };
  const spec = DEPOSIT_ACCOUNTS[role];
  const found = (await lookups.accounts()).find(
    (row) => normalizeName(row.name) === normalizeName(spec.name),
  );
  let id: string;
  if (found) {
    if (!found.active) return { state: "off", name: found.name };
    id = found.id;
  } else {
    if (!takeWrite(ctx)) return { state: "more" };
    const ids = await loadRequestIds(ctx.connectionId, [
      ctx.connectionId,
      ctx.realmId,
      "account",
      role,
    ]);
    await ctx.pace();
    try {
      const made = await createQboAccount(
        ctx.connectionId,
        { name: spec.name, subType: spec.subType },
        ids.id(),
      );
      id = made.id;
    } catch (err) {
      if (!isPermanent(err)) throw err;
      await ids.rejected();
      return { state: "failed", err };
    }
  }
  // Only an empty column is filled: an account someone picked stays.
  await prisma.quickBooksConnection.updateMany({
    where: { id: ctx.connectionId, [spec.column]: null },
    data: { [spec.column]: id },
  });
  known[role] = id;
  return { state: "ok", id };
}

/** The "Refunds" service item, to the income account picked at connect. */
export async function ensureRefundItem(
  ctx: SyncContext,
  known: { refundItemId: string | null },
): Promise<EnsureResult> {
  if (known.refundItemId) return { state: "ok", id: known.refundItemId };
  const found = matchItem(REFUND_ITEM_NAME, await ctx.qboItems());
  let id = found?.id ?? null;
  if (!id) {
    const reactivated = await findOrReactivateItem(ctx, REFUND_ITEM_NAME);
    if (reactivated && reactivated.state !== "ok") return reactivated;
    if (reactivated) id = reactivated.id;
  }
  if (!id) {
    const incomeAccountId = ctx.incomeAccountId;
    if (!incomeAccountId) {
      return {
        state: "failed",
        err: new QboApiError("No income account picked", 400, null, "no_income_account"),
      };
    }
    if (!takeWrite(ctx)) return { state: "more" };
    const ids = await loadRequestIds(ctx.connectionId, [
      ctx.connectionId,
      ctx.realmId,
      "item",
      "refundItemId",
    ]);
    await ctx.pace();
    try {
      const made = await saveQboItem(
        ctx.connectionId,
        itemCreateBody(REFUND_ITEM_NAME, incomeAccountId),
        ids.id([REFUND_ITEM_NAME]),
      );
      id = made.id;
    } catch (err) {
      if (!isPermanent(err)) throw err;
      await ids.rejected();
      return { state: "failed", err };
    }
  }
  // Only an empty column is filled, like the accounts: an item someone picked stays.
  await prisma.quickBooksConnection.updateMany({
    where: { id: ctx.connectionId, refundItemId: null },
    data: { refundItemId: id },
  });
  known.refundItemId = id;
  return { state: "ok", id };
}
