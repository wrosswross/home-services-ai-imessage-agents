import "server-only";

import { qboRequest } from "@/records/lib/quickbooks/api";

/**
 * QuickBooks customers and items (Accounting API v3, minorversion 75).
 *
 * Lists are read with the query endpoint, `startposition` from 1 and at most
 * 1,000 rows a page (Intuit's cap), until a short page. The query asks for
 * every active row with no WHERE on names, so no owner text is ever put into
 * a query string; matching happens in memory (match.ts). Default queries
 * return active rows only, which is what matching wants: an inactive record
 * can't take new invoices.
 *
 * Creates carry `requestid` (at most 50 characters, unique per company):
 * Intuit answers a repeated requestid with the first response instead of
 * making a second record. Updates are sparse and carry the current SyncToken.
 */

const PAGE = 1000;
/** A safety stop, not a business limit: 50,000 rows. */
const MAX_PAGES = 50;

export type QboCustomer = {
  id: string;
  syncToken: string;
  displayName: string;
  email: string | null;
  phones: string[];
  city: string | null;
  line1: string | null;
};

export type QboItem = {
  id: string;
  syncToken: string;
  name: string;
  type: string;
};

type Row = Record<string, unknown>;

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const nested = (row: Row, key: string, field: string): string | null => {
  const inner = row[key];
  return inner && typeof inner === "object" ? str((inner as Row)[field]) : null;
};

export function toQboCustomer(row: Row): QboCustomer | null {
  const id = str(row.Id);
  const displayName = str(row.DisplayName);
  if (!id || !displayName) return null;
  // Projects are customers in the API; invoices go to the customer, not a project.
  if (row.IsProject === true) return null;
  const phones = ["PrimaryPhone", "Mobile", "AlternatePhone"]
    .map((key) => nested(row, key, "FreeFormNumber"))
    .filter((value): value is string => Boolean(value));
  return {
    id,
    syncToken: str(row.SyncToken) ?? "0",
    displayName,
    email: nested(row, "PrimaryEmailAddr", "Address"),
    phones,
    city: nested(row, "BillAddr", "City"),
    line1: nested(row, "BillAddr", "Line1"),
  };
}

export function toQboItem(row: Row): QboItem | null {
  const id = str(row.Id);
  const name = str(row.Name);
  const type = str(row.Type);
  if (!id || !name || !type) return null;
  return { id, syncToken: str(row.SyncToken) ?? "0", name, type };
}

async function queryAll(connectionId: string, entity: "Customer" | "Item"): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const start = page * PAGE + 1;
    const body = await qboRequest<{ QueryResponse?: Record<string, unknown> }>(
      connectionId,
      "query",
      { query: { query: `select * from ${entity} startposition ${start} maxresults ${PAGE}` } },
    );
    const list = body.QueryResponse?.[entity];
    const batch = Array.isArray(list) ? (list as Row[]) : [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return rows;
}

/** Every active customer in the company. CorePlus reads, one per 1,000. */
export async function listQboCustomers(connectionId: string): Promise<QboCustomer[]> {
  return (await queryAll(connectionId, "Customer")).flatMap((row) => {
    const customer = toQboCustomer(row);
    return customer ? [customer] : [];
  });
}

/** Every active item. Categories and bundles can't go on an invoice line, so they're left out. */
export async function listQboItems(connectionId: string): Promise<QboItem[]> {
  return (await queryAll(connectionId, "Item")).flatMap((row) => {
    const item = toQboItem(row);
    return item && item.type !== "Category" && item.type !== "Group" ? [item] : [];
  });
}

export async function readQboCustomer(
  connectionId: string,
  id: string,
): Promise<QboCustomer | null> {
  const body = await qboRequest<{ Customer?: Row }>(
    connectionId,
    `customer/${encodeURIComponent(id)}`,
  );
  return body.Customer ? toQboCustomer(body.Customer) : null;
}

export type SavedEntity = { id: string; syncToken: string; name: string };

const saved = (row: Row | undefined, nameKey: "DisplayName" | "Name"): SavedEntity => {
  const id = row ? str(row.Id) : null;
  const name = row ? str(row[nameKey]) : null;
  if (!row || !id || !name) throw new Error("QuickBooks answered without the record");
  return { id, syncToken: str(row.SyncToken) ?? "0", name };
};

/** POST customer. `body` is a full create or a sparse update (Id, SyncToken, sparse). */
export async function saveQboCustomer(
  connectionId: string,
  body: Row,
  requestId?: string,
): Promise<SavedEntity> {
  const res = await qboRequest<{ Customer?: Row }>(connectionId, "customer", {
    body,
    query: requestId ? { requestid: requestId } : {},
  });
  return saved(res.Customer, "DisplayName");
}

export async function saveQboItem(
  connectionId: string,
  body: Row,
  requestId?: string,
): Promise<SavedEntity> {
  const res = await qboRequest<{ Item?: Row }>(connectionId, "item", {
    body,
    query: requestId ? { requestid: requestId } : {},
  });
  return saved(res.Item, "Name");
}

/** The current SyncToken, after Intuit answered 5010 (stale object). */
export async function readQboSyncToken(
  connectionId: string,
  entity: "customer" | "item",
  id: string,
): Promise<string | null> {
  const body = await qboRequest<Record<string, Row | undefined>>(
    connectionId,
    `${entity}/${encodeURIComponent(id)}`,
  );
  const row = body[entity === "customer" ? "Customer" : "Item"];
  return row ? str(row.SyncToken) : null;
}
