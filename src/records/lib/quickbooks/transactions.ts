import "server-only";

import { qboRequest } from "@/records/lib/quickbooks/api";

/**
 * QuickBooks invoices, payments, payment methods and the two accounts the
 * Tip and Discounts items need (Accounting API v3, minorversion 75 through
 * qboRequest). Creates carry `requestid` so a retried create returns the
 * first answer instead of a second record; updates and voids carry the
 * current SyncToken. Every call goes through the connection's refresh lease
 * (tokens.ts) and throws QboThrottledError on Intuit's 429.
 */

type Row = Record<string, unknown>;

export type SavedTxn = { id: string; syncToken: string; docNumber: string | null };

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const savedTxn = (row: Row | undefined): SavedTxn => {
  const id = row ? str(row.Id) : null;
  if (!row || !id) throw new Error("QuickBooks answered without the record");
  return { id, syncToken: str(row.SyncToken) ?? "0", docNumber: str(row.DocNumber) };
};

const withRequestId = (requestId?: string): Record<string, string> =>
  requestId ? { requestid: requestId } : {};

/** POST invoice: a create (with requestid) or a sparse update. */
export async function saveQboInvoice(
  connectionId: string,
  body: Row,
  requestId?: string,
): Promise<SavedTxn> {
  const res = await qboRequest<{ Invoice?: Row }>(connectionId, "invoice", {
    body,
    query: withRequestId(requestId),
  });
  return savedTxn(res.Invoice);
}

/** POST invoice?operation=void with Id and SyncToken. Amounts go to zero; the record stays. */
export async function voidQboInvoice(connectionId: string, body: Row): Promise<SavedTxn> {
  const res = await qboRequest<{ Invoice?: Row }>(connectionId, "invoice", {
    body,
    query: { operation: "void" },
  });
  return savedTxn(res.Invoice);
}

export async function saveQboPayment(
  connectionId: string,
  body: Row,
  requestId?: string,
): Promise<SavedTxn> {
  const res = await qboRequest<{ Payment?: Row }>(connectionId, "payment", {
    body,
    query: withRequestId(requestId),
  });
  return savedTxn(res.Payment);
}

/** The current SyncToken after Intuit answered 5010 (someone changed it in QuickBooks). */
export async function readTxnSyncToken(
  connectionId: string,
  entity: "invoice" | "payment",
  id: string,
): Promise<string | null> {
  const body = await qboRequest<Record<string, Row | undefined>>(
    connectionId,
    `${entity}/${encodeURIComponent(id)}`,
  );
  const row = body[entity === "invoice" ? "Invoice" : "Payment"];
  return row ? str(row.SyncToken) : null;
}

/** Whether an item or customer is still active (after Intuit answered 610). */
export async function readQboActive(
  connectionId: string,
  entity: "item" | "customer",
  id: string,
): Promise<{ active: boolean; name: string | null } | null> {
  try {
    const body = await qboRequest<Record<string, Row | undefined>>(
      connectionId,
      `${entity}/${encodeURIComponent(id)}`,
    );
    const row = body[entity === "item" ? "Item" : "Customer"];
    if (!row) return null;
    return {
      active: row.Active !== false,
      name: str(entity === "item" ? row.Name : row.DisplayName),
    };
  } catch {
    return null;
  }
}

export type QboNamed = { id: string; name: string };

/** Every payment method (a short list; one read). */
export async function listQboPaymentMethods(connectionId: string): Promise<QboNamed[]> {
  const body = await qboRequest<{ QueryResponse?: { PaymentMethod?: unknown[] } }>(
    connectionId,
    "query",
    { query: { query: "select Id, Name from PaymentMethod maxresults 1000" } },
  );
  const rows = Array.isArray(body.QueryResponse?.PaymentMethod)
    ? body.QueryResponse.PaymentMethod
    : [];
  return rows.flatMap((raw) => {
    const row = (raw ?? {}) as Row;
    const id = str(row.Id);
    const name = str(row.Name);
    return id && name ? [{ id, name }] : [];
  });
}

export async function createQboPaymentMethod(
  connectionId: string,
  name: string,
  requestId: string,
): Promise<QboNamed> {
  const res = await qboRequest<{ PaymentMethod?: Row }>(connectionId, "paymentmethod", {
    body: { Name: name.slice(0, 31) },
    query: { requestid: requestId },
  });
  const id = res.PaymentMethod ? str(res.PaymentMethod.Id) : null;
  if (!id) throw new Error("QuickBooks answered without the payment method");
  return { id, name };
}

/** Active income accounts, to find Tips and Discounts given by name. */
export async function listQboIncomeAccounts(connectionId: string): Promise<QboNamed[]> {
  const body = await qboRequest<{ QueryResponse?: { Account?: unknown[] } }>(
    connectionId,
    "query",
    {
      query: { query: "select Id, Name from Account where AccountType = 'Income' maxresults 1000" },
    },
  );
  const rows = Array.isArray(body.QueryResponse?.Account) ? body.QueryResponse.Account : [];
  return rows.flatMap((raw) => {
    const row = (raw ?? {}) as Row;
    const id = str(row.Id);
    const name = str(row.Name);
    return id && name ? [{ id, name }] : [];
  });
}

export async function createQboIncomeAccount(
  connectionId: string,
  input: { name: string; subType?: string },
  requestId: string,
): Promise<QboNamed> {
  const res = await qboRequest<{ Account?: Row }>(connectionId, "account", {
    body: {
      Name: input.name,
      AccountType: "Income",
      ...(input.subType ? { AccountSubType: input.subType } : {}),
    },
    query: { requestid: requestId },
  });
  const id = res.Account ? str(res.Account.Id) : null;
  if (!id) throw new Error("QuickBooks answered without the account");
  return { id, name: input.name };
}
