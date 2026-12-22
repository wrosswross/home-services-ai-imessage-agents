import type { NeedsYouRow } from "@/records/lib/inbox/types";

import { ATTENTION_FALLBACK_ACTION, isAttentionAction, type AttentionAction } from "./actions";

export type InvoiceActionInput = {
  status: string;
  totalCents: number;
  sendFailedAt: string | Date | null;
  dueAt: string | Date | null;
};

export type QuoteActionInput = {
  status: string;
  totalCents: number;
};

/**
 * Map a comms Needs You row onto the closed action union.
 * Unknown kinds fall back to review_details. Never returns an arbitrary string.
 */
export function isStorefrontBookingTaskTitle(title: string | undefined): boolean {
  return /^new booking from /i.test(title?.trim() ?? "");
}

export function mapCommsTaskAction(row: {
  kind: string;
  title?: string;
  draftDocument?: NeedsYouRow["draftDocument"];
}): AttentionAction {
  switch (row.kind) {
    case "confirm_send":
      return row.draftDocument ? "approve_and_send" : "complete_missing_details";
    case "quote_requested":
      if (row.draftDocument && (row.draftDocument.totalCents ?? 0) > 0) return "review";
      return "complete_missing_details";
    case "callback_requested":
      return isStorefrontBookingTaskTitle(row.title)
        ? "booking_response"
        : ATTENTION_FALLBACK_ACTION;
    case "schedule_conflict":
      return "schedule_review";
    case "crew_attention":
      return "crew_issue_review";
    case "review":
      return "review";
    // Both are the owner's to read; the task's own chip (a pay-link
    // reminder through Vinny) is the quick action, not an invoice mutation.
    case "autopay_failed":
    case "payment_disputed":
    // Meta lead ads: the owner reads it and fixes it in the drawer.
    case "lead_ads_disconnected":
    case "lead_ads_form_check":
    // QuickBooks: the owner reads it; picks happen on the QuickBooks screen.
    case "quickbooks_sync":
      return "review";
    default:
      return ATTENTION_FALLBACK_ACTION;
  }
}

export function mapInvoiceAction(input: InvoiceActionInput): AttentionAction {
  if (input.sendFailedAt) return ATTENTION_FALLBACK_ACTION;
  if (input.status === "overdue") return "reminder";
  if (input.status === "sent" || input.status === "viewed") {
    if (input.dueAt) return "reminder";
  }
  if (input.status === "draft") {
    return input.totalCents > 0 ? "approve_and_send" : "complete_missing_details";
  }
  return ATTENTION_FALLBACK_ACTION;
}

export function mapQuoteAction(input: QuoteActionInput): AttentionAction {
  if (input.status !== "draft") return ATTENTION_FALLBACK_ACTION;
  return input.totalCents > 0 ? "approve_and_send" : "complete_missing_details";
}

export function mapBookingAction(): AttentionAction {
  return "booking_response";
}

export function mapRescheduleAction(): AttentionAction {
  return "schedule_review";
}

export function mapCrewIssueAction(): AttentionAction {
  return "crew_issue_review";
}

export function mapContactRepairAction(): AttentionAction {
  return "contact_repair";
}

export function mapJobCloseoutAction(): AttentionAction {
  return "job_closeout";
}

/**
 * Rejects caller-supplied mutation names that are not in the closed union.
 * Used by tests and any future adapter that reads an untrusted action string.
 */
export function resolveAttentionAction(value: string): AttentionAction {
  return isAttentionAction(value) ? value : ATTENTION_FALLBACK_ACTION;
}
