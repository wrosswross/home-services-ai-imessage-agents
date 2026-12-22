// Durable scheduling approval, stored in conversationContext.collectedFacts.
//
// A provider approving a time is a decision, not a per-turn opinion. Without a
// record of it, every turn re-derives permission from working hours and asks
// again: a loop where the provider approved the same Friday slot four
// times (10:08, 10:19, 10:25, 10:28) and Village still asked.
//
// Once a slot is approved here, availability reads stop re-litigating it and
// the booking tools stop asking the provider to confirm what they already said.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";

/** A scheduling decision is good for a day. Longer than a document-send TTL. */
export const SCHEDULING_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export const SCHEDULING_APPROVAL_KEY = "scheduling_approval";

export type SchedulingApproval = {
  startIso: string;
  durationMinutes?: number;
  /** calendarCustomerKey of who the slot is for, so one group cannot approve another's. */
  customerKey?: string | null;
  /** True when the provider knowingly overrode working hours or a conflict. */
  overrideApproved: boolean;
  approvedAt: string;
  approvedByActorId?: string | null;
};

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function parseSchedulingApproval(
  collectedFacts: Record<string, unknown> | null | undefined,
): SchedulingApproval | null {
  const raw = collectedFacts?.[SCHEDULING_APPROVAL_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const rec = raw as Record<string, unknown>;
  const startIso = asString(rec.startIso);
  const approvedAt = asString(rec.approvedAt);
  if (!startIso || !approvedAt) return null;
  if (Number.isNaN(new Date(startIso).getTime())) return null;

  return {
    startIso,
    durationMinutes:
      typeof rec.durationMinutes === "number" ? rec.durationMinutes : undefined,
    customerKey: asString(rec.customerKey) ?? null,
    overrideApproved: rec.overrideApproved === true,
    approvedAt,
    approvedByActorId: asString(rec.approvedByActorId) ?? null,
  };
}

export function schedulingApprovalToRecord(
  approval: SchedulingApproval,
): Record<string, unknown> {
  return { [SCHEDULING_APPROVAL_KEY]: { ...approval } };
}

export function isApprovalFresh(
  approval: SchedulingApproval,
  now: Date = new Date(),
  ttlMs: number = SCHEDULING_APPROVAL_TTL_MS,
): boolean {
  const approvedAt = new Date(approval.approvedAt);
  if (Number.isNaN(approvedAt.getTime())) return false;
  return now.getTime() - approvedAt.getTime() <= ttlMs;
}

/** Same instant to the minute. Two ISO spellings of one time must match. */
export function isSameSlot(approval: SchedulingApproval, startIso: string): boolean {
  const a = new Date(approval.startIso).getTime();
  const b = new Date(startIso).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return Math.floor(a / 60_000) === Math.floor(b / 60_000);
}

function localDayKey(instantIso: string, timezone: string): string | null {
  const date = new Date(instantIso);
  if (Number.isNaN(date.getTime())) return null;
  // en-CA renders as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(date);
}

/** True when the approval lands on the given local calendar day. */
export function approvalCoversDay(
  approval: SchedulingApproval,
  dateIso: string,
  timezone: string,
): boolean {
  return localDayKey(approval.startIso, timezone) === dateIso.trim();
}

function customerKeysMatch(
  approval: SchedulingApproval,
  customerKey: string | null | undefined,
): boolean {
  const approved = approval.customerKey?.trim().toLowerCase();
  const wanted = customerKey?.trim().toLowerCase();
  // An approval with no customer on it predates attribution; do not let it
  // travel to a named customer it may not belong to.
  if (!approved || !wanted) return !approved && !wanted;
  return approved === wanted;
}

/**
 * True when the provider already approved this exact slot for this customer and
 * the approval has not gone stale. Callers use this to skip re-asking.
 */
export function isSlotApproved(
  collectedFacts: Record<string, unknown> | null | undefined,
  opts: {
    startIso: string;
    customerKey?: string | null;
    now?: Date;
    ttlMs?: number;
  },
): boolean {
  const approval = parseSchedulingApproval(collectedFacts);
  if (!approval) return false;
  if (!isApprovalFresh(approval, opts.now, opts.ttlMs)) return false;
  if (!isSameSlot(approval, opts.startIso)) return false;
  return customerKeysMatch(approval, opts.customerKey);
}

/** Fresh override approval for a day, used to stop "that day has no hours" loops. */
export function findDayOverrideApproval(
  collectedFacts: Record<string, unknown> | null | undefined,
  opts: {
    dateIso: string;
    timezone: string;
    customerKey?: string | null;
    /**
     * Skip the customer check. Only safe on a single-customer thread
     * (homeowner_dm, customer_group), where the one approval on file cannot
     * belong to anyone else.
     */
    anyCustomer?: boolean;
    now?: Date;
    ttlMs?: number;
  },
): SchedulingApproval | null {
  const approval = parseSchedulingApproval(collectedFacts);
  if (!approval) return null;
  if (!approval.overrideApproved) return null;
  if (!isApprovalFresh(approval, opts.now, opts.ttlMs)) return null;
  if (!approvalCoversDay(approval, opts.dateIso, opts.timezone)) return null;
  if (!opts.anyCustomer && !customerKeysMatch(approval, opts.customerKey)) return null;
  return approval;
}

export async function recordSchedulingApproval(
  conversationId: string,
  approval: SchedulingApproval,
): Promise<void> {
  await mergeCollectedFacts(conversationId, schedulingApprovalToRecord(approval));
}

export async function loadSchedulingApproval(
  conversationId: string,
): Promise<SchedulingApproval | null> {
  return parseSchedulingApproval(await loadCollectedFacts(conversationId));
}

export async function clearSchedulingApproval(conversationId: string): Promise<void> {
  await mergeCollectedFacts(conversationId, { [SCHEDULING_APPROVAL_KEY]: null });
}
