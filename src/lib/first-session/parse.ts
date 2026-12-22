export type FirstSessionRole = "home_service" | "need_work";

export type ParseFirstSessionReply =
  | { kind: "choice"; role: FirstSessionRole; leftover: string }
  | { kind: "ambiguous" };

const NUMBERED_HOME = /^\s*1(?:[.)]|\s|$)/;
const NUMBERED_WORK = /^\s*2(?:[.)]|\s|$)/;

function hasHomeServiceSignal(lower: string, raw: string): boolean {
  if (NUMBERED_HOME.test(raw)) return true;
  if (/\bi run a home service\b/.test(lower)) return true;
  if (/\brun a home service\b/.test(lower)) return true;
  if (/\bhome service provider\b/.test(lower)) return true;
  if (/\byes\b/.test(lower)) return true;
  return false;
}

function hasNeedWorkSignal(lower: string, raw: string): boolean {
  if (NUMBERED_WORK.test(raw)) return true;
  if (/\bneed work\b/.test(lower)) return true;
  if (/\bat my house\b/.test(lower)) return true;
  if (/\bhouse\b/.test(lower)) return true;
  if (/\bno\b/.test(lower)) return true;
  return false;
}

function stripHomeServicePrefix(body: string): string {
  return body
    .replace(/^\s*1(?:[.)]|\b)\s*/i, "")
    .replace(/^\s*yes[,.]?\s*/i, "")
    .replace(/^\s*i run a home service[,.]?\s*/i, "")
    .replace(/^\s*home service provider[,.]?\s*/i, "")
    .trim();
}

function stripNeedWorkPrefix(body: string): string {
  return body
    .replace(/^\s*2(?:[.)]|\b)\s*/i, "")
    .replace(/^\s*no[,.]?\s*/i, "")
    .replace(/^\s*i need work at my house[,.]?\s*/i, "")
    .replace(/^\s*i need work[,.]?\s*/i, "")
    .trim();
}

/**
 * Accept 1 / 2, yes / no, and the locked phrases. Both or neither is ambiguous.
 * Never treat the word "provider" alone as a yes.
 */
export function parseFirstSessionReply(body: string): ParseFirstSessionReply {
  const raw = body.trim();
  if (!raw) return { kind: "ambiguous" };

  const lower = raw.toLowerCase();
  const homeService = hasHomeServiceSignal(lower, raw);
  const needWork = hasNeedWorkSignal(lower, raw);

  if (homeService && needWork) return { kind: "ambiguous" };
  if (homeService) {
    return { kind: "choice", role: "home_service", leftover: stripHomeServicePrefix(raw) };
  }
  if (needWork) {
    return { kind: "choice", role: "need_work", leftover: stripNeedWorkPrefix(raw) };
  }
  return { kind: "ambiguous" };
}
