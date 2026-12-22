import "server-only";

import { QboApiError } from "@/records/lib/quickbooks/api";
import { readQboSyncToken, type SavedEntity } from "@/records/lib/quickbooks/entities";

/**
 * One QuickBooks write with Intuit's two recoverable answers handled:
 * 6240 (the name is taken by another customer, vendor or employee, or by
 * another item) tries the next name; 5010 (stale SyncToken, someone edited
 * the record in QuickBooks) reads the current SyncToken and tries once more.
 *
 * Anything that may pass on its own (throttling, a busy or refused token,
 * Intuit 5xx, a network error) is thrown so the whole run retries or stops.
 * A 4xx that won't pass by retrying comes back as a failure to log.
 */

export const DUPLICATE_NAME = "6240";
export const STALE_OBJECT = "5010";

export type WriteFailure = {
  ok: false;
  code: string | null;
  status: number;
  intuitTid: string | null;
  message: string;
};

export type WriteOutcome = { ok: true; saved: SavedEntity } | WriteFailure;

/** A QuickBooks answer that retrying the same request won't change. */
export function isPermanent(err: unknown): err is QboApiError {
  return (
    err instanceof QboApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 401 &&
    err.status !== 429
  );
}

const failure = (err: QboApiError): WriteFailure => ({
  ok: false,
  code: err.code,
  status: err.status,
  intuitTid: err.intuitTid,
  message: err.detail ?? err.message,
});

/** Create with the first name QuickBooks accepts. `write` gets each name in turn. */
export async function createWithNames(
  names: readonly string[],
  write: (name: string) => Promise<SavedEntity>,
): Promise<WriteOutcome> {
  let last: QboApiError | null = null;
  for (const name of names) {
    try {
      return { ok: true, saved: await write(name) };
    } catch (err) {
      if (!isPermanent(err)) throw err;
      if (err.code !== DUPLICATE_NAME) return failure(err);
      last = err;
    }
  }
  return last
    ? failure(last)
    : { ok: false, code: null, status: 400, intuitTid: null, message: "No name to send" };
}

/**
 * A sparse update. `names` are DisplayName or Name values to try in order;
 * `null` means "leave the name as it is" and is the last resort on a clash.
 */
export async function updateWithRetry(input: {
  connectionId: string;
  entity: "customer" | "item";
  qboId: string;
  syncToken: string;
  names: readonly (string | null)[];
  write: (syncToken: string, name: string | null) => Promise<SavedEntity>;
}): Promise<WriteOutcome> {
  let syncToken = input.syncToken;
  let refreshed = false;
  let last: QboApiError | null = null;
  for (let i = 0; i < input.names.length; i += 1) {
    const name = input.names[i] ?? null;
    try {
      return { ok: true, saved: await input.write(syncToken, name) };
    } catch (err) {
      if (!isPermanent(err)) throw err;
      if (err.code === STALE_OBJECT && !refreshed) {
        refreshed = true;
        const current = await readQboSyncToken(input.connectionId, input.entity, input.qboId);
        if (!current) return failure(err);
        syncToken = current;
        i -= 1;
        continue;
      }
      if (err.code !== DUPLICATE_NAME) return failure(err);
      last = err;
    }
  }
  return last
    ? failure(last)
    : { ok: false, code: null, status: 400, intuitTid: null, message: "Nothing to send" };
}
