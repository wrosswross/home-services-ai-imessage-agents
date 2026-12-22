/**
 * Intuit's `intuit_tid` from any error that kept it (QboApiError, the token
 * errors in oauth.ts, QboRefreshBusyError). Intuit support asks for this id
 * to trace a call, so failure logs carry it. No "server-only" import: account
 * deletion reads it too and stays free of QuickBooks config.
 */
export function intuitTidOf(err: unknown): string | null {
  if (typeof err !== "object" || err === null || !("intuitTid" in err)) return null;
  const tid = (err as { intuitTid?: unknown }).intuitTid;
  return typeof tid === "string" && tid.length > 0 ? tid : null;
}
