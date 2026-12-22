import "server-only";

import { prisma } from "@/records/lib/prisma";
import { fetchQboAccounts, fetchQboItemsById, setQboItemIncomeAccount } from "@/records/lib/quickbooks/api";
import { listQboItems } from "@/records/lib/quickbooks/entities";
import {
  ACCOUNT_COLUMNS,
  accountChoices,
  buildMappingRows,
  findChoice,
  type MappingAccount,
  type MappingConnection,
  type MappingItem,
} from "@/records/lib/quickbooks/mappings";
import { dateKeyInZone, dateToDateKey } from "@/records/lib/quickbooks/picks";
import type {
  QuickBooksAccountChoice,
  QuickBooksMappingChange,
  QuickBooksMappingsResponse,
} from "@/records/lib/quickbooks/view-types";

/**
 * Accounts and items: read what each mapping points to, and save
 * an owner's change. Changes steer only what Village sends next; nothing
 * already in QuickBooks is touched, except that a new tips account is set on
 * Village's own Tip item, which QuickBooks applies to tips sent from then on.
 * The send-from date is shown, never changed here: it is fixed at Start sending.
 */

const CONNECTION_SELECT = {
  id: true,
  status: true,
  syncStartedAt: true,
  syncFrom: true,
  depositAccountId: true,
  depositAccountName: true,
  incomeAccountId: true,
  incomeAccountName: true,
  stripeFeesAccountId: true,
  villageFeesAccountId: true,
  refundsClearingAccountId: true,
  disputesAccountId: true,
  cardPaymentsToCheckAccountId: true,
  stripeBalanceClearingAccountId: true,
  tipItemId: true,
  refundItemId: true,
} as const;

type ConnectionRow = NonNullable<Awaited<ReturnType<typeof readConnection>>>;

async function readConnection(providerProfileId: string) {
  return prisma.quickBooksConnection.findUnique({
    where: { providerProfileId },
    select: CONNECTION_SELECT,
  });
}

/** Sending, so there is something to map (the confirm screen owns the picks before that). */
export async function readSendingConnection(
  providerProfileId: string,
): Promise<ConnectionRow | null> {
  const row = await readConnection(providerProfileId);
  return row && row.status === "active" && row.syncStartedAt ? row : null;
}

const toMappingConnection = (row: ConnectionRow): MappingConnection => ({
  ...row,
  syncFrom: row.syncFrom ? dateToDateKey(row.syncFrom) : null,
});

type Snapshot = {
  accounts: MappingAccount[];
  tipItem: MappingItem | null;
  refundItem: MappingItem | null;
};

/** Two QuickBooks reads: every account, then Village's Tip and Refunds items by id. */
async function readSnapshot(row: ConnectionRow): Promise<Snapshot> {
  const [accounts, items] = await Promise.all([
    fetchQboAccounts(row.id),
    fetchQboItemsById(
      row.id,
      [row.tipItemId, row.refundItemId].filter((id): id is string => Boolean(id)),
    ),
  ]);
  const item = (id: string | null) =>
    id ? (items.find((found) => found.id === id) ?? null) : null;
  return { accounts, tipItem: item(row.tipItemId), refundItem: item(row.refundItemId) };
}

const respond = (
  row: ConnectionRow,
  snapshot: Snapshot,
  today: string,
): QuickBooksMappingsResponse => ({
  rows: buildMappingRows({ connection: toMappingConnection(row), ...snapshot }),
  choices: accountChoices(snapshot.accounts),
  today,
});

export async function loadQuickBooksMappings(
  row: ConnectionRow,
  timezone: string,
  now: Date = new Date(),
): Promise<QuickBooksMappingsResponse> {
  return respond(row, await readSnapshot(row), dateKeyInZone(now, timezone));
}

/** Service items the Refunds row can point at, by name. Read only when that row opens. */
export async function loadRefundItemChoices(
  connectionId: string,
): Promise<QuickBooksAccountChoice[]> {
  return (await listQboItems(connectionId))
    .filter((item) => item.type === "Service")
    .map((item) => ({ id: item.id, name: item.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

export type SaveMappingResult =
  | { ok: true; mappings: QuickBooksMappingsResponse }
  | { ok: false; reason: "invalid" | "not_found" | "not_connected" | "locked" };

/**
 * Saves one change. Account ids are checked against QuickBooks again so a
 * stale sheet can't save an account that is gone, off, or of the wrong type.
 */
export async function saveQuickBooksMapping(
  providerProfileId: string,
  timezone: string,
  change: QuickBooksMappingChange,
  now: Date = new Date(),
): Promise<SaveMappingResult> {
  const row = await readSendingConnection(providerProfileId);
  if (!row) return { ok: false, reason: "not_connected" };
  const today = dateKeyInZone(now, timezone);

  // The send-from date is picked once, before Start sending. Records are
  // chosen by it alone, so moving it later would strand what is already in
  // QuickBooks and moving it earlier would leave payments never deposited.
  if (change.role === "sync_from") return { ok: false, reason: "locked" };

  const snapshot = await readSnapshot(row);
  let data: Record<string, string> | null = null;

  switch (change.role) {
    case "deposit":
    case "income": {
      const found = findChoice(
        snapshot.accounts,
        change.role === "deposit" ? "bank" : "income",
        change.id,
      );
      if (!found) return { ok: false, reason: "not_found" };
      data =
        change.role === "deposit"
          ? { depositAccountId: found.id, depositAccountName: found.name.slice(0, 200) }
          : { incomeAccountId: found.id, incomeAccountName: found.name.slice(0, 200) };
      break;
    }
    case "stripe_fees":
    case "village_fees":
    case "disputes":
    case "refunds_clearing":
    case "card_payments_to_check":
    case "stripe_balance_clearing": {
      const group =
        change.role === "refunds_clearing" ||
        change.role === "card_payments_to_check" ||
        change.role === "stripe_balance_clearing"
          ? "current_asset"
          : "expense";
      const found = findChoice(snapshot.accounts, group, change.id);
      if (!found) return { ok: false, reason: "not_found" };
      data = { [ACCOUNT_COLUMNS[change.role]]: found.id };
      break;
    }
    case "tips": {
      const tip = snapshot.tipItem;
      const found = findChoice(snapshot.accounts, "income", change.id);
      if (!tip || !found) return { ok: false, reason: "not_found" };
      const saved = await setQboItemIncomeAccount(row.id, tip, found.id);
      snapshot.tipItem = { ...tip, ...saved, incomeAccountName: found.name };
      return { ok: true, mappings: respond(row, snapshot, today) };
    }
    case "refund_item": {
      const items = await loadRefundItemChoices(row.id);
      const found = items.find((item) => item.id === change.id);
      if (!found) return { ok: false, reason: "not_found" };
      data = { refundItemId: found.id };
      snapshot.refundItem = {
        id: found.id,
        name: found.name,
        syncToken: "0",
        incomeAccountId: null,
        incomeAccountName: null,
      };
      break;
    }
  }

  if (!data) return { ok: false, reason: "invalid" };
  const updated = await prisma.quickBooksConnection.update({
    where: { id: row.id },
    data,
    select: CONNECTION_SELECT,
  });
  return { ok: true, mappings: respond(updated, snapshot, today) };
}
