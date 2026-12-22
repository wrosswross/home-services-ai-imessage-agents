/**
 * Shared OK-result formatting for create_quote / create_invoice.
 * Forces an honest delivery line + the public Link the provider must see.
 */

export type DocumentCreateDelivery = {
  kind: "quote" | "invoice";
  customerName: string;
  /** e.g. INV-0013 (invoices only) */
  documentNumber?: string | null;
  formattedTotal: string;
  publicPageUrl: string;
  pdfUrl: string;
  token?: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  textedOk: boolean;
  emailedOk: boolean;
  /**
   * SMS: the Link is appended to the agent's reply as one message, so the
   * "send it?" question can never arrive before the link.
   */
  providerPreviewAttached: boolean;
  /** Where the provider is chatting. App chat must show the Link in-thread. */
  surface?: "sms" | "app";
  crmCustomerId?: string | null;
  extraLines?: string[];
  /** Invoice was paid in person before it was created, so it reads as a receipt. */
  isPaid?: boolean;
  /**
   * What to do about sending. Replaces the default "end
   * with the send question" when the document is already queued or the
   * one-time auto-send question should be asked instead.
   */
  sendInstruction?: string;
};

/**
 * Links Vinny gives the owner carry ?preview=1, so the owner
 * opening one never counts as the customer's view; the page's Share button
 * hands out the clean link.
 */
export function ownerLink(publicPageUrl: string): string {
  return publicPageUrl.includes("?") ? `${publicPageUrl}&preview=1` : `${publicPageUrl}?preview=1`;
}

const DEFAULT_SEND_INSTRUCTION =
  "End with the send question, e.g. Want any changes, or should I send it? On any yes (yes / send it / ok / 👍), call send_quote or send_invoice with Token.";

/** Tool-result marker: the reply step appends this result's Link to the SMS. */
export const PROVIDER_PREVIEW_ATTACHED_MARKER = "Provider preview: Link attached to your reply";

/** "Receipt" for an already-paid invoice, otherwise "Invoice" / "Quote". */
export function documentLabelFor(kind: "quote" | "invoice", isPaid?: boolean): string {
  if (kind === "quote") return "Quote";
  return isPaid ? "Receipt" : "Invoice";
}

/** Build the multi-line tool OK body (caller wraps with formatToolOk). */
export function formatDocumentCreateResult(d: DocumentCreateDelivery): string {
  const label = documentLabelFor(d.kind, d.isPaid);
  const channels: string[] = [];
  if (d.textedOk && d.customerPhone) {
    channels.push(`texted customer (${d.customerPhone})`);
  }
  if (d.emailedOk && d.customerEmail) {
    channels.push(`emailed customer (${d.customerEmail})`);
  }

  const headline =
    channels.length > 0
      ? `${label} created and ${channels.join(" and ")}.`
      : `${label} created. Not delivered to the customer yet. Share the Link below, or ask me to send it.`;

  const delivery =
    channels.length > 0
      ? channels.join("; ")
      : "none (provider_preview_only)";

  const surface = d.surface ?? "sms";
  const send = d.sendInstruction ?? DEFAULT_SEND_INSTRUCTION;
  const previewLines =
    surface === "app"
      ? [
          "Provider preview: shown in Village chat (include Link in your reply; app also renders OG card)",
          `IMPORTANT: Include the Link URL in your Village chat reply so the provider can open it. Offer edits. ${send} Never claim customer delivery unless Delivery says so.`,
        ]
      : d.providerPreviewAttached
        ? [
            `${PROVIDER_PREVIEW_ATTACHED_MARKER} automatically`,
            `IMPORTANT: Do NOT paste the Link URL in your SMS reply; Village adds it to the end of your message. Keep the reply short. ${send} Never claim customer delivery unless Delivery says so.`,
          ]
        : [
            "Provider preview: none. Paste Link in your reply",
            `IMPORTANT: Paste the Link URL in your reply. Offer edits. ${send} Never claim customer delivery unless Delivery says so.`,
          ];

  const lines = [
    headline,
    `Customer: ${d.customerName}`,
    ...(d.documentNumber ? [`${label}: ${d.documentNumber}`] : []),
    `Total: ${d.formattedTotal}`,
    `Link: ${ownerLink(d.publicPageUrl)}`,
    `PDF: ${d.pdfUrl}`,
    ...(d.token ? [`Token: ${d.token}`] : []),
    `Delivery: ${delivery}`,
    ...previewLines,
  ];

  if (d.isPaid) {
    lines.push(
      "Marked paid (collected in person). It sends as a receipt: no Pay button, no payment reminders. " +
        "Tell the provider it will go out as a paid receipt so the customer is not asked for money.",
    );
  }
  if (d.crmCustomerId) lines.push(`CRM linked: ${d.crmCustomerId}`);
  if (d.extraLines) lines.push(...d.extraLines);
  return lines.join("\n");
}

/** Provider-facing preview parts: caption SMS, then URL-only for OG unfurl. */
export function buildProviderPreviewParts(opts: {
  kind: "quote" | "invoice";
  documentNumber?: string | null;
  customerName: string;
  formattedTotal: string;
  publicPageUrl: string;
  isPaid?: boolean;
}): { caption: string; url: string } {
  const label = documentLabelFor(opts.kind, opts.isPaid);
  const head = opts.documentNumber
    ? `${label} ${opts.documentNumber} for ${opts.customerName} - ${opts.formattedTotal}`
    : `${label} for ${opts.customerName} - ${opts.formattedTotal}`;
  const paidLine = opts.isPaid ? "\nMarked paid, so nothing will be due." : "";
  return {
    caption: `${head}${paidLine}\nReply if you want any changes.`,
    url: opts.publicPageUrl,
  };
}

/** @deprecated Prefer buildProviderPreviewParts + blooioSendWithLinkPreview. */
export function buildProviderPreviewSms(opts: {
  kind: "quote" | "invoice";
  documentNumber?: string | null;
  customerName: string;
  formattedTotal: string;
  publicPageUrl: string;
}): string {
  const parts = buildProviderPreviewParts(opts);
  return [parts.caption, parts.url].join("\n");
}
