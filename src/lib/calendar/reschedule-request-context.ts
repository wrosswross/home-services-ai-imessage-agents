import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";

export const ACTIVE_RESCHEDULE_REQUEST_FACT = "active_job_day_reschedule_request";
export const PENDING_GROUP_OPENER_FACT = "__pending_group_opener";
/** Per-request opener send receipts. Survives re-linking the active request. */
export const RESCHEDULE_OPENER_SENDS_FACT = "__reschedule_opener_sends";

export type RescheduleOpenerSendRecord = {
  messageSid: string;
};

export function parseRescheduleOpenerSends(
  facts: Record<string, unknown>,
): Record<string, RescheduleOpenerSendRecord> {
  const raw = facts[RESCHEDULE_OPENER_SENDS_FACT];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const out: Record<string, RescheduleOpenerSendRecord> = {};
  for (const [requestId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!requestId || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const messageSid = (value as Record<string, unknown>).messageSid;
    if (typeof messageSid === "string" && messageSid) {
      out[requestId] = { messageSid };
    }
  }
  return out;
}

export async function loadRescheduleOpenerSend(
  conversationId: string,
  requestId: string,
): Promise<RescheduleOpenerSendRecord | null> {
  const facts = await loadCollectedFacts(conversationId);
  return parseRescheduleOpenerSends(facts)[requestId] ?? null;
}

export async function recordRescheduleOpenerSend(
  conversationId: string,
  requestId: string,
  messageSid: string,
): Promise<void> {
  const facts = await loadCollectedFacts(conversationId);
  const existing = parseRescheduleOpenerSends(facts);
  await mergeCollectedFacts(conversationId, {
    [RESCHEDULE_OPENER_SENDS_FACT]: {
      ...existing,
      [requestId]: { messageSid },
    },
  });
}

export type LinkedRescheduleRequest = {
  requestId: string;
  jobDayId: string;
  status: string;
  /** Snapshot from the last signed Village fetch. Not placed in URLs. */
  draftText?: string;
};

export function parseLinkedRescheduleRequest(
  facts: Record<string, unknown>,
): LinkedRescheduleRequest | null {
  const raw = facts[ACTIVE_RESCHEDULE_REQUEST_FACT];
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.requestId !== "string" || !row.requestId) return null;
  if (typeof row.jobDayId !== "string" || !row.jobDayId) return null;
  return {
    requestId: row.requestId,
    jobDayId: row.jobDayId,
    status: typeof row.status === "string" ? row.status : "pending",
    draftText: typeof row.draftText === "string" ? row.draftText : undefined,
  };
}

export function isActiveLinkedReschedule(
  request: LinkedRescheduleRequest | null,
): request is LinkedRescheduleRequest {
  return request !== null && (request.status === "pending" || request.status === "needs_attention");
}

export async function loadLinkedRescheduleRequest(
  conversationId: string,
): Promise<LinkedRescheduleRequest | null> {
  const facts = await loadCollectedFacts(conversationId);
  return parseLinkedRescheduleRequest(facts);
}

export async function linkRescheduleRequest(
  conversationId: string,
  request: LinkedRescheduleRequest,
  extra?: Record<string, unknown>,
): Promise<void> {
  await mergeCollectedFacts(conversationId, {
    [ACTIVE_RESCHEDULE_REQUEST_FACT]: request,
    ...(extra ?? {}),
  });
}

export async function updateLinkedRescheduleStatus(
  conversationId: string,
  status: string,
): Promise<void> {
  const current = await loadLinkedRescheduleRequest(conversationId);
  if (!current) return;
  await mergeCollectedFacts(conversationId, {
    [ACTIVE_RESCHEDULE_REQUEST_FACT]: { ...current, status },
  });
}
