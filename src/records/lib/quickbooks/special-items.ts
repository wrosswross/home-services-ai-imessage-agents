import "server-only";

import type { InvoicePaymentMethod, Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { saveQboItem } from "@/records/lib/quickbooks/entities";
import {
  DISCOUNT_ITEM_NAME,
  DISCOUNTS_ACCOUNT_NAME,
  PAYMENT_METHOD_NAMES,
  TIP_ITEM_NAME,
  TIPS_ACCOUNT_NAME,
} from "@/records/lib/quickbooks/invoice-payloads";
import { matchItem, normalizeName } from "@/records/lib/quickbooks/match";
import { itemCreateBody } from "@/records/lib/quickbooks/payloads";
import { isPermanent } from "@/records/lib/quickbooks/push-records";
import { findOrReactivateItem } from "@/records/lib/quickbooks/reactivate-item";
import { loadRequestIds } from "@/records/lib/quickbooks/request-ids";
import { once, takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import {
  createQboIncomeAccount,
  createQboPaymentMethod,
  listQboIncomeAccounts,
  listQboPaymentMethods,
  type QboNamed,
} from "@/records/lib/quickbooks/transactions";

/**
 * The records invoices and payments need besides the service items, each
 * found by name or made the first time an invoice needs it:
 * - "Tip" item to a "Tips" income account, for the tip line.
 * - "Discounts" item to a "Discounts given" income account, for credit lines.
 * - Payment methods (Credit Card, Cash, Check, Venmo, Zelle).
 * Ids are kept on the connection so each is looked up once per company.
 */

export type Ensured =
  | { state: "ok"; id: string }
  | { state: "more" }
  | { state: "failed"; err: unknown };

export type SpecialLookups = {
  incomeAccounts: () => Promise<QboNamed[]>;
  paymentMethods: () => Promise<QboNamed[]>;
};

export function specialLookups(connectionId: string): SpecialLookups {
  return {
    incomeAccounts: once(() => listQboIncomeAccounts(connectionId)),
    paymentMethods: once(() => listQboPaymentMethods(connectionId)),
  };
}

const byName = (rows: readonly QboNamed[], names: readonly string[]): QboNamed | null => {
  for (const name of names) {
    const found = rows.find((row) => normalizeName(row.name) === normalizeName(name));
    if (found) return found;
  }
  return null;
};

/**
 * One create, with the failure written back as a value; throttling and token
 * trouble still throw. A rejection counts, so the next try gets a new
 * requestid (request-ids.ts); a timeout keeps it.
 */
async function attempt<T>(
  ctx: SyncContext,
  record: readonly string[],
  work: (requestId: string) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; err: unknown }> {
  const ids = await loadRequestIds(ctx.connectionId, [ctx.connectionId, ctx.realmId, ...record]);
  try {
    return { ok: true, value: await work(ids.id()) };
  } catch (err) {
    if (!isPermanent(err)) throw err;
    await ids.rejected();
    return { ok: false, err };
  }
}

async function ensureItem(
  ctx: SyncContext,
  lookups: SpecialLookups,
  spec: {
    column: "tipItemId" | "discountItemId";
    itemName: string;
    accountName: string;
    accountSubType?: string;
  },
): Promise<Ensured> {
  const found = matchItem(spec.itemName, await ctx.qboItems());
  let id = found?.id ?? null;
  if (!id) {
    // Turned off in QuickBooks: on again, rather than a create that fails on the name.
    const reactivated = await findOrReactivateItem(ctx, spec.itemName);
    if (reactivated && reactivated.state !== "ok") return reactivated;
    if (reactivated) id = reactivated.id;
  }
  if (!id) {
    let account = byName(await lookups.incomeAccounts(), [spec.accountName]);
    if (!account) {
      if (!takeWrite(ctx)) return { state: "more" };
      await ctx.pace();
      const made = await attempt(ctx, ["account", spec.accountName], (requestId) =>
        createQboIncomeAccount(
          ctx.connectionId,
          { name: spec.accountName, subType: spec.accountSubType },
          requestId,
        ),
      );
      if (!made.ok) return { state: "failed", err: made.err };
      account = made.value;
    }
    if (!takeWrite(ctx)) return { state: "more" };
    await ctx.pace();
    const accountId = account.id;
    const made = await attempt(ctx, ["item", spec.column, spec.itemName], (requestId) =>
      saveQboItem(ctx.connectionId, itemCreateBody(spec.itemName, accountId), requestId),
    );
    if (!made.ok) return { state: "failed", err: made.err };
    id = made.value.id;
  }
  await prisma.quickBooksConnection.update({
    where: { id: ctx.connectionId },
    data: { [spec.column]: id },
  });
  return { state: "ok", id };
}

export const ensureTipItem = (ctx: SyncContext, lookups: SpecialLookups) =>
  ensureItem(ctx, lookups, {
    column: "tipItemId",
    itemName: TIP_ITEM_NAME,
    accountName: TIPS_ACCOUNT_NAME,
  });

export const ensureDiscountItem = (ctx: SyncContext, lookups: SpecialLookups) =>
  ensureItem(ctx, lookups, {
    column: "discountItemId",
    itemName: DISCOUNT_ITEM_NAME,
    accountName: DISCOUNTS_ACCOUNT_NAME,
    accountSubType: "DiscountsRefundsGiven",
  });

export type PaymentMethodIds = Partial<Record<InvoicePaymentMethod, string>>;

export function readPaymentMethodIds(value: Prisma.JsonValue | null): PaymentMethodIds {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: PaymentMethodIds = {};
  for (const key of Object.keys(PAYMENT_METHOD_NAMES) as (keyof typeof PAYMENT_METHOD_NAMES)[]) {
    const id = (value as Record<string, unknown>)[key];
    if (typeof id === "string" && id) out[key] = id;
  }
  return out;
}

/** The QuickBooks PaymentMethod id for a Village method, found or made once. */
export async function ensurePaymentMethod(
  ctx: SyncContext,
  lookups: SpecialLookups,
  ids: PaymentMethodIds,
  method: Exclude<InvoicePaymentMethod, "other">,
): Promise<Ensured> {
  const known = ids[method];
  if (known) return { state: "ok", id: known };
  const names = PAYMENT_METHOD_NAMES[method];
  let found = byName(await lookups.paymentMethods(), names);
  if (!found) {
    if (!takeWrite(ctx)) return { state: "more" };
    await ctx.pace();
    const made = await attempt(ctx, ["paymentmethod", method], (requestId) =>
      createQboPaymentMethod(ctx.connectionId, names[0]!, requestId),
    );
    if (!made.ok) return { state: "failed", err: made.err };
    found = made.value;
  }
  ids[method] = found.id;
  await prisma.quickBooksConnection.update({
    where: { id: ctx.connectionId },
    data: { paymentMethodIds: ids as Prisma.InputJsonValue },
  });
  return { state: "ok", id: found.id };
}
