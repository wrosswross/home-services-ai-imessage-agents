import "server-only";

import { qboRequest } from "@/records/lib/quickbooks/api";
import type { SavedTxn } from "@/records/lib/quickbooks/transactions";

/**
 * QuickBooks calls for deposits: Deposit, JournalEntry and
 * RefundReceipt creates (each with `requestid`, so a retried create returns
 * the first answer), their deletes (Id and SyncToken; QuickBooks has no void
 * for a deposit, and deleting one puts its payments back in Undeposited
 * Funds), and the account lookups and creates. Every call goes through the
 * connection's refresh lease (tokens.ts).
 */

type Row = Record<string, unknown>;

export type DepositEntity = "deposit" | "journalentry" | "refundreceipt";

const RESPONSE_KEY: Record<DepositEntity, string> = {
  deposit: "Deposit",
  journalentry: "JournalEntry",
  refundreceipt: "RefundReceipt",
};

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const saved = (row: Row | undefined): SavedTxn => {
  const id = row ? str(row.Id) : null;
  if (!row || !id) throw new Error("QuickBooks answered without the record");
  return { id, syncToken: str(row.SyncToken) ?? "0", docNumber: str(row.DocNumber) };
};

export async function createQboTxn(
  connectionId: string,
  entity: DepositEntity,
  body: Row,
  requestId: string,
): Promise<SavedTxn> {
  const res = await qboRequest<Record<string, Row | undefined>>(connectionId, entity, {
    body,
    query: { requestid: requestId },
  });
  return saved(res[RESPONSE_KEY[entity]]);
}

/** POST {entity}?operation=delete with Id and SyncToken. */
export async function deleteQboTxn(
  connectionId: string,
  entity: DepositEntity,
  link: { qboId: string; syncToken: string },
): Promise<void> {
  await qboRequest(connectionId, entity, {
    body: { Id: link.qboId, SyncToken: link.syncToken },
    query: { operation: "delete" },
  });
}

/** The current SyncToken, or null when QuickBooks no longer has it. */
export async function readQboTxnSyncToken(
  connectionId: string,
  entity: DepositEntity,
  id: string,
): Promise<string | null> {
  const body = await qboRequest<Record<string, Row | undefined>>(
    connectionId,
    `${entity}/${encodeURIComponent(id)}`,
  );
  const row = body[RESPONSE_KEY[entity]];
  return row ? str(row.SyncToken) : null;
}

export type QboAccountRow = { id: string; name: string; active: boolean };

/** Accounts with these exact names, active or not (one read). Names are Village's own. */
export async function findQboAccountsByName(
  connectionId: string,
  names: readonly string[],
): Promise<QboAccountRow[]> {
  if (names.length === 0) return [];
  const list = names.map((name) => `'${name.replace(/'/g, "\\'")}'`).join(", ");
  const body = await qboRequest<{ QueryResponse?: { Account?: unknown[] } }>(
    connectionId,
    "query",
    {
      query: {
        query: `select Id, Name, Active from Account where Name in (${list}) and Active in (true, false) maxresults 100`,
      },
    },
  );
  const rows = Array.isArray(body.QueryResponse?.Account) ? body.QueryResponse.Account : [];
  return rows.flatMap((raw) => {
    const row = (raw ?? {}) as Row;
    const id = str(row.Id);
    const name = str(row.Name);
    return id && name ? [{ id, name, active: row.Active !== false }] : [];
  });
}

export type QboItemRow = {
  id: string;
  name: string;
  active: boolean;
  syncToken: string;
  type: string | null;
};

/**
 * Items with this exact name, active or not (one read). The item lists the
 * matching passes read hold active items only, so a turned-off item of the
 * same name is only seen here. The name is Village's own (never owner text).
 */
export async function findQboItemsByName(
  connectionId: string,
  name: string,
): Promise<QboItemRow[]> {
  const body = await qboRequest<{ QueryResponse?: { Item?: unknown[] } }>(connectionId, "query", {
    query: {
      query: `select Id, Name, Active, SyncToken, Type from Item where Name = '${name.replace(/'/g, "\\'")}' and Active in (true, false) maxresults 10`,
    },
  });
  const rows = Array.isArray(body.QueryResponse?.Item) ? body.QueryResponse.Item : [];
  return rows.flatMap((raw) => {
    const row = (raw ?? {}) as Row;
    const id = str(row.Id);
    const itemName = str(row.Name);
    if (!id || !itemName) return [];
    return [
      {
        id,
        name: itemName,
        active: row.Active !== false,
        syncToken: str(row.SyncToken) ?? "0",
        type: str(row.Type),
      },
    ];
  });
}

/** Account create with its detail type only; QuickBooks sets the type from it. */
export async function createQboAccount(
  connectionId: string,
  input: { name: string; subType: string },
  requestId: string,
): Promise<{ id: string; name: string }> {
  const res = await qboRequest<{ Account?: Row }>(connectionId, "account", {
    body: { Name: input.name, AccountSubType: input.subType },
    query: { requestid: requestId },
  });
  const id = res.Account ? str(res.Account.Id) : null;
  if (!id) throw new Error("QuickBooks answered without the account");
  return { id, name: input.name };
}
