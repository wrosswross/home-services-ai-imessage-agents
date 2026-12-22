import type { InboxChannel, InboxQuickAction } from "@/lib/inbox/types";

const QUICK_ACTION_TEXT: Record<Exclude<InboxQuickAction, "custom">, (name: string) => string> = {
  on_my_way: (name) => `Mark me on my way for ${name}.`,
  running_late: (name) => `Tell ${name} I'm running late.`,
  reschedule: (name) => `Reschedule ${name}'s appointment.`,
  send_reminder: (name) =>
    `Send ${name} a payment or appointment reminder. If this is an unpaid invoice, include the actual payment URL in the customer message (not just the invoice number).`,
  request_review: (name) => `Send ${name} a review request.`,
  confirm_pending: () => "Yes, send it.",
  reject_pending: () => "No, don't send it. Hold off for now.",
  draft_quote: (name) =>
    `Draft a quote for ${name} from their thread. Propose line items and a total for my approval before sending.`,
  draft_invoice: (name) =>
    `Draft an invoice for ${name} for the completed work. Propose line items and a total for my approval before sending.`,
  ask_for_photos: (name) =>
    `Ask ${name} to send photos of the area so I can scope the job accurately.`,
  propose_times: (name) =>
    `Check my calendar and propose two or three open times to ${name} for this job.`,
};

type ComposeDelegateBodyInput = {
  quickAction?: InboxQuickAction;
  message?: string;
  contactDisplayName: string | null;
  channel: InboxChannel;
  /** When set, fallbacks say "crew member" instead of "customer". */
  contactKind?: "customer" | "crew" | null;
  /** The Needs You item this request is about, so Vinny knows the ask. */
  task?: { title: string; preview: string } | null;
};

const TASK_PREVIEW_MAX = 400;

/** "Handle this for me" with no quick action: do the obvious next step safely. */
function handleItBody(name: string): string {
  return (
    `Handle this for me with ${name}: do the next step that closes it out. ` +
    "Check with me before sending a price, a time, or anything that commits me."
  );
}

function cleanMessage(input: string | undefined): string | null {
  const cleaned = input?.trim();
  return cleaned && cleaned.length > 0 ? cleaned : null;
}

export function composeDelegateBody(input: ComposeDelegateBodyInput): string {
  const message = cleanMessage(input.message);
  const isCrew = input.contactKind === "crew";
  const name =
    input.contactDisplayName?.trim() ||
    (isCrew ? "the crew member" : "the customer");
  const action = input.quickAction;

  let body = "";
  if (action && action !== "custom") {
    body = QUICK_ACTION_TEXT[action](name);
  }

  if (message) {
    body = body ? `${body} ${message}` : message;
  }

  if (!body && input.task) {
    body = handleItBody(name);
  }

  if (!body) {
    throw new Error("Delegate body requires quickAction or message");
  }

  if (input.task?.title.trim()) {
    const preview = input.task.preview.trim();
    const clipped =
      preview.length > TASK_PREVIEW_MAX ? `${preview.slice(0, TASK_PREVIEW_MAX - 1)}…` : preview;
    body += `\nNeeds You item: ${input.task.title.trim()}${clipped ? `. ${clipped}` : ""}`;
  }

  const prefixName =
    input.contactDisplayName?.trim() || (isCrew ? "Crew member" : "Customer");
  return `[Inbox · Re: ${prefixName} · ${input.channel}]\n${body}`;
}
