// The block of context the provider agent gets when the owner acts from
// their inbox: which customer thread they were looking at, the last customer
// message and its attachments.

import type { InboxDelegateContext } from "@/lib/inbox/delegate-context";

function fallback(value: string | null): string {
  return value ?? "(unknown)";
}

export function buildInboxContextBlock(context: InboxDelegateContext): string {
  const attachments = context.lastCustomerAttachments ?? [];
  const attachmentLines = attachments.map(
    (attachment) =>
      `  - ${attachment.filename} (${attachment.mimeType}, attachment id: ${attachment.id}): ${attachment.marker}`,
  );

  const lines = [
    "## Inbox delegate context",
    "The provider sent this from the Village Inbox dashboard about a customer thread.",
    `- Customer: ${fallback(context.contactDisplayName)} (actor id: ${fallback(context.customerActorId)})`,
    `- Referenced conversation: ${fallback(context.referencedConversationId)}`,
    `- Channel: ${context.channel ?? "(unknown)"}`,
    `- Email subject: ${fallback(context.emailSubject)}`,
    `- Last customer message: ${fallback(context.lastCustomerMessageSnippet)}`,
    attachments.length > 0
      ? `- Last customer attachments:\n${attachmentLines.join("\n")}`
      : "- Last customer attachments: (none)",
    `- Quick action: ${context.quickAction ?? "(none)"}`,
    `- Pending quote/invoice confirmation: ${context.pendingConfirmation ? "yes" : "no"}`,
    "",
    "Use this context, do not ask which customer when ids are present.",
    "Customer-facing messages must go through tools, reply only to the provider on this thread.",
    "",
    "When the provider taps Draft quote or asks for a quote for this customer:",
    "1. Read the referenced thread context and last customer message.",
    "2. If customer photos are attached, inspect them with photo_triage before saying whether you can scope the work.",
    "3. Propose line items with prices from get_service_menu when possible.",
    "4. When name + address + line items are known, call draft_quote. If preview was texted, do not paste the Link again; wait for send confirmation before send_quote.",
  ];

  return lines.join("\n");
}
