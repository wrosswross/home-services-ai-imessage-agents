import "server-only";

import { QBO_API_BASE_URLS, QBO_MINOR_VERSION } from "@/records/lib/quickbooks/config";
import { getQboAccess, type QboAccess } from "@/records/lib/quickbooks/tokens";

/**
 * Reads against the QuickBooks Accounting API (v3), pinned to minor version
 * 75. Every call sends the bearer token and Accept: application/json, and
 * keeps Intuit's `intuit_tid` response header on errors so support can trace
 * a call. A 401 refreshes once and retries (the token can be revoked early).
 *
 * Reads are CorePlus calls, which Intuit meters: the company name, the bank
 * and income accounts, and the customer and item lists for matching
 * (entities.ts). Creates and updates are Core calls and not metered.
 */

const API_TIMEOUT_MS = 15_000;

export class QboApiError extends Error {
  readonly status: number;
  readonly intuitTid: string | null;
  /** Intuit's Fault error code (e.g. "6240" duplicate name, "5010" stale SyncToken). */
  readonly code: string | null;
  readonly detail: string | null;
  constructor(
    message: string,
    status: number,
    intuitTid: string | null,
    code: string | null = null,
    detail: string | null = null,
  ) {
    super(message);
    this.name = "QboApiError";
    this.status = status;
    this.intuitTid = intuitTid;
    this.code = code;
    this.detail = detail;
  }
}

/** Intuit said slow down (HTTP 429, ThrottleExceeded). Retry after `retryAfterMs`. */
export class QboThrottledError extends QboApiError {
  readonly retryAfterMs: number;
  constructor(intuitTid: string | null, retryAfterMs: number) {
    super("QuickBooks is busy", 429, intuitTid, "003001");
    this.name = "QboThrottledError";
    this.retryAfterMs = retryAfterMs;
  }
}

export function qboApiUrl(access: Pick<QboAccess, "environment" | "realmId">, path: string): URL {
  const url = new URL(
    `/v3/company/${encodeURIComponent(access.realmId)}/${path.replace(/^\/+/, "")}`,
    QBO_API_BASE_URLS[access.environment],
  );
  url.searchParams.set("minorversion", String(QBO_MINOR_VERSION));
  return url;
}

type FaultBody = { Fault?: { Error?: { code?: unknown; Message?: unknown; Detail?: unknown }[] } };

/** The first error in Intuit's Fault body, if the body has one. */
export function parseQboFault(body: unknown): { code: string | null; detail: string | null } {
  const first = (body as FaultBody | null)?.Fault?.Error?.[0];
  const code = first?.code;
  const detail = first?.Detail ?? first?.Message;
  return {
    code: typeof code === "string" || typeof code === "number" ? String(code) : null,
    detail: typeof detail === "string" ? detail.slice(0, 300) : null,
  };
}

const retryAfterMs = (res: Response): number => {
  const seconds = Number.parseInt(res.headers.get("retry-after") ?? "", 10);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) * 1000 : 60_000;
};

const readJson = async (res: Response): Promise<unknown> => {
  try {
    return await res.json();
  } catch {
    return null;
  }
};

async function send(access: QboAccess, url: URL, body: unknown | undefined): Promise<Response> {
  return fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${access.accessToken}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}

/**
 * One call to a v3 path for a connection. GET without `body`, POST with it.
 * A 401 refreshes once (through the refresh lease) and retries. 429 throws
 * QboThrottledError; any other failure throws QboApiError with Intuit's
 * Fault code and the `intuit_tid` header.
 */
export async function qboRequest<T>(
  connectionId: string,
  path: string,
  options: { query?: Record<string, string>; body?: unknown } = {},
): Promise<T> {
  let access = await getQboAccess(connectionId);
  const url = qboApiUrl(access, path);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
  let res = await send(access, url, options.body);
  if (res.status === 401) {
    access = await getQboAccess(connectionId, { force: true });
    res = await send(access, url, options.body);
  }
  const intuitTid = res.headers.get("intuit_tid");
  if (res.status === 429) throw new QboThrottledError(intuitTid, retryAfterMs(res));
  if (!res.ok) {
    const fault = parseQboFault(await readJson(res));
    if (fault.code === "003001" || fault.code === "3001") {
      throw new QboThrottledError(intuitTid, retryAfterMs(res));
    }
    throw new QboApiError(
      `QuickBooks answered ${res.status}`,
      res.status,
      intuitTid,
      fault.code,
      fault.detail,
    );
  }
  return (await res.json()) as T;
}

/** GET a v3 path for a connection; `query` params are added after minorversion. */
export async function qboGet<T>(
  connectionId: string,
  path: string,
  query: Record<string, string> = {},
): Promise<T> {
  return qboRequest<T>(connectionId, path, { query });
}

export type QboAccount = {
  id: string;
  name: string;
  accountType: string;
  accountSubType: string | null;
};

export type QboCompanyInfo = {
  /** CompanyInfo.CompanyName, for the screen. */
  name: string | null;
  /** CompanyInfo.Country ("US" for a US company), for the tax code on lines. */
  country: string | null;
};

const clippedText = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** The company's display name and country, in one CompanyInfo read. */
export async function fetchQboCompanyInfo(
  connectionId: string,
  realmId: string,
): Promise<QboCompanyInfo> {
  const body = await qboGet<{ CompanyInfo?: { CompanyName?: unknown; Country?: unknown } }>(
    connectionId,
    `companyinfo/${encodeURIComponent(realmId)}`,
  );
  return {
    name: clippedText(body.CompanyInfo?.CompanyName, 200),
    country: clippedText(body.CompanyInfo?.Country, 64),
  };
}

/**
 * The company name for a grant that isn't stored as the live connection yet
 * (a different company, held until the owner answers). Null on any failure.
 */
export async function fetchQboCompanyNameWithToken(
  access: Pick<QboAccess, "environment" | "realmId" | "accessToken">,
): Promise<string | null> {
  try {
    const url = qboApiUrl(access, `companyinfo/${encodeURIComponent(access.realmId)}`);
    const res = await send({ ...access, connectionId: "" }, url, undefined);
    if (!res.ok) return null;
    const body = (await res.json()) as { CompanyInfo?: { CompanyName?: unknown } };
    const name = body.CompanyInfo?.CompanyName;
    return typeof name === "string" && name.trim() ? name.trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** Active bank and income accounts, for the confirm screen's picks. */
export async function fetchQboPickAccounts(connectionId: string): Promise<QboAccount[]> {
  const body = await qboGet<{ QueryResponse?: { Account?: unknown[] } }>(connectionId, "query", {
    query:
      "select Id, Name, AccountType, AccountSubType from Account where AccountType in ('Bank', 'Income') maxresults 1000",
  });
  const rows = Array.isArray(body.QueryResponse?.Account) ? body.QueryResponse.Account : [];
  return rows.flatMap((raw) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    if (typeof row.Id !== "string" || typeof row.Name !== "string") return [];
    if (typeof row.AccountType !== "string") return [];
    return [
      {
        id: row.Id,
        name: row.Name,
        accountType: row.AccountType,
        accountSubType: typeof row.AccountSubType === "string" ? row.AccountSubType : null,
      },
    ];
  });
}

type QboRow = Record<string, unknown>;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * Every account, active or not, for Accounts and items: names for
 * the ids Village keeps, and the lists the shared sheet offers. One read.
 */
export async function fetchQboAccounts(
  connectionId: string,
): Promise<(QboAccount & { active: boolean })[]> {
  const body = await qboGet<{ QueryResponse?: { Account?: unknown[] } }>(connectionId, "query", {
    query:
      "select Id, Name, AccountType, AccountSubType, Active from Account where Active in (true, false) maxresults 1000",
  });
  const rows = Array.isArray(body.QueryResponse?.Account) ? body.QueryResponse.Account : [];
  return rows.flatMap((raw) => {
    const row = (raw ?? {}) as QboRow;
    const id = text(row.Id);
    const name = text(row.Name);
    const accountType = text(row.AccountType);
    if (!id || !name || !accountType) return [];
    return [
      {
        id,
        name,
        accountType,
        accountSubType: text(row.AccountSubType),
        active: row.Active !== false,
      },
    ];
  });
}

export type QboItemRef = {
  id: string;
  name: string;
  type: string | null;
  syncToken: string;
  incomeAccountId: string | null;
  incomeAccountName: string | null;
};

const toItemRef = (row: QboRow): QboItemRef | null => {
  const id = text(row.Id);
  const name = text(row.Name);
  if (!id || !name) return null;
  const income = (row.IncomeAccountRef ?? null) as QboRow | null;
  return {
    id,
    name,
    type: text(row.Type),
    syncToken: text(row.SyncToken) ?? "0",
    incomeAccountId: income ? text(income.value) : null,
    incomeAccountName: income ? text(income.name) : null,
  };
};

/** QuickBooks ids are digits; anything else never reaches a query string. */
const QBO_ID = /^\d{1,20}$/;

/** Items by id, active or not (Village's Tip and Refunds items). One read. */
export async function fetchQboItemsById(
  connectionId: string,
  ids: readonly string[],
): Promise<QboItemRef[]> {
  const safe = [...new Set(ids.filter((id) => QBO_ID.test(id)))];
  if (safe.length === 0) return [];
  const list = safe.map((id) => `'${id}'`).join(", ");
  const body = await qboGet<{ QueryResponse?: { Item?: unknown[] } }>(connectionId, "query", {
    query: `select * from Item where Id in (${list}) and Active in (true, false) maxresults 100`,
  });
  const rows = Array.isArray(body.QueryResponse?.Item) ? body.QueryResponse.Item : [];
  return rows.flatMap((raw) => {
    const item = toItemRef((raw ?? {}) as QboRow);
    return item ? [item] : [];
  });
}

/**
 * Points an item at another income account (sparse update with the current
 * SyncToken). QuickBooks applies it to what is sent next; transactions
 * already in QuickBooks keep their lines.
 */
export async function setQboItemIncomeAccount(
  connectionId: string,
  item: { id: string; syncToken: string },
  incomeAccountId: string,
): Promise<QboItemRef> {
  const res = await qboRequest<{ Item?: QboRow }>(connectionId, "item", {
    body: {
      Id: item.id,
      SyncToken: item.syncToken,
      sparse: true,
      IncomeAccountRef: { value: incomeAccountId },
    },
  });
  const saved = res.Item ? toItemRef(res.Item) : null;
  if (!saved) throw new Error("QuickBooks answered without the item");
  return saved;
}
