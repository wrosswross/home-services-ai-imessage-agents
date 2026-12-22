// Hard-write tools stay on the durable generate-reply step (Sonnet escalate).
// Talk/notify tools (reads, request_callback, record-fact, photo triage,
// quote accept/decline, scope note) are not writes.

export const WRITE_TOOL_NAMES = new Set([
  "mark_job_status",
  "reschedule_calendar_invite",
  "cancel_calendar_invite",
  "send_calendar_invite",
  "create_job",
  "lock_standing_plan",
  // Plan renewals: sends the asks, ends or renews plans, texts customers.
  "plan_renewals",
  "settle_plan_renewal",
  "answer_plan_renewal",
  // Plan offer after a one-time job: records their answer, hands back the link.
  "answer_plan_offer",
  "move_booked_job",
  "settle_route_request",
  "update_job_price",
  "hold_calendar_slot",
  "record_payment",
  "update_invoice",
  "void_invoice",
  "update_quote",
  "withdraw_quote",
  "set_lead_status",
  "undo_lead_status",
  "update_expense",
  "delete_expense",
  "remove_job_photos",
  "send_payment_reminder",
  "save_payment_note",
  "import_customer_spreadsheet",
  "report_job_execution",
  // Opens a group text: keep the durable checkpoint so a send retry never reruns it.
  "bring_in_founder",
]);

const WRITE_DOCUMENT_RE = /^(create|draft|send)_(quote|invoice)\b/;

export function isWriteToolName(name: string): boolean {
  if (WRITE_TOOL_NAMES.has(name)) return true;
  return WRITE_DOCUMENT_RE.test(name);
}
