import type { AttentionAction } from "./actions";
import type {
  AttentionEntityKind,
  AttentionFact,
  AttentionLane,
} from "./types";

/**
 * Inbox copy keys for Focus reason chips. Lib returns the key, never English.
 * UI: `t(item.focusReason as FocusReasonKey)`.
 */
export const FOCUS_REASON_KEYS = [
  "inbox.focus.reason.missingDetails",
  "inbox.focus.reason.scheduleConflict",
  "inbox.focus.reason.crewIssue",
  "inbox.focus.reason.vinnyFounderDraft",
  "inbox.focus.reason.readyToSend",
  "inbox.focus.reason.missingContact",
  "inbox.focus.reason.paymentReminder",
  "inbox.focus.reason.needsReview",
  "inbox.focus.reason.jobCloseout",
  "inbox.focus.reason.bookingRequest",
] as const;

export type FocusReasonKey = (typeof FOCUS_REASON_KEYS)[number];

export type LaneSource = {
  action: AttentionAction;
  amountCents: number | null;
  entityKind: AttentionEntityKind | null;
  facts: readonly AttentionFact[];
};

function factValue(facts: readonly AttentionFact[], key: string): string | undefined {
  return facts.find((fact) => fact.key === key)?.value;
}

function hasPricedArtifact(item: LaneSource): boolean {
  return (item.amountCents ?? 0) > 0;
}

function isQuoteOrInvoice(item: LaneSource): boolean {
  return item.entityKind === "quote" || item.entityKind === "invoice";
}

/**
 * Ready: send/booking/closeout, or a priced review (quote_requested + draft).
 * To draft: Vinny can draft and there is no priced artifact.
 * Needs call: everything else.
 */
export function deriveLane(item: LaneSource): AttentionLane {
  if (item.action === "approve_and_send") return "ready";
  if (item.action === "booking_response") return "ready";
  if (item.action === "job_closeout") return "ready";
  if (item.action === "review" && hasPricedArtifact(item)) return "ready";

  if (!hasPricedArtifact(item)) {
    const taskKind = factValue(item.facts, "taskKind");
    if (taskKind === "quote_requested") return "to_draft";
    if (item.action === "complete_missing_details" && isQuoteOrInvoice(item)) return "to_draft";
  }

  return "needs_call";
}

/** Reason chip from action + taskKind, not the rank-band `reason` string. */
export function deriveFocusReason(item: LaneSource): FocusReasonKey {
  if (deriveLane(item) === "to_draft") return "inbox.focus.reason.vinnyFounderDraft";

  switch (item.action) {
    case "complete_missing_details":
      return "inbox.focus.reason.missingDetails";
    case "schedule_review":
      return "inbox.focus.reason.scheduleConflict";
    case "crew_issue_review":
      return "inbox.focus.reason.crewIssue";
    case "contact_repair":
      return "inbox.focus.reason.missingContact";
    case "reminder":
      return "inbox.focus.reason.paymentReminder";
    case "approve_and_send":
      return "inbox.focus.reason.readyToSend";
    case "booking_response":
      return "inbox.focus.reason.bookingRequest";
    case "job_closeout":
      return "inbox.focus.reason.jobCloseout";
    case "review":
      return hasPricedArtifact(item)
        ? "inbox.focus.reason.readyToSend"
        : "inbox.focus.reason.needsReview";
    default:
      return "inbox.focus.reason.needsReview";
  }
}

export function contactDelivery(
  phone: string | null | undefined,
  email: string | null | undefined,
): {
  sms: boolean;
  email: boolean;
  customerEmail: string | null;
  customerPhone: string | null;
  smsThread: "group" | "direct" | null;
} | null {
  const customerPhone = phone?.trim() || null;
  const customerEmail = email?.trim() || null;
  if (!customerPhone && !customerEmail) return null;
  return {
    sms: Boolean(customerPhone),
    email: Boolean(customerEmail),
    customerEmail,
    customerPhone,
    smsThread: null,
  };
}
