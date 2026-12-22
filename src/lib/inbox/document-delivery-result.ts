// Per-channel outcome of delivering a quote/invoice to a customer.
//
// Kept in its own dependency-free module so tools and tests can format a
// delivery summary without pulling in the whole send pipeline (Blooio,
// AgentMail, Inngest, Prisma).

/** Outcome of one delivery channel. `skipped` means we never attempted it. */
export type ChannelDeliveryResult =
  | { status: "sent" }
  | { status: "delivered" }
  | { status: "queued"; reason?: string }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string }
  | { status: "unknown"; reason?: string };

export type DocumentDelivery = {
  sms: ChannelDeliveryResult;
  email: ChannelDeliveryResult;
  /**
   * Which SMS thread carried the document. Quotes/invoices prefer the
   * Village+provider+customer group; relays often stay 1:1.
   */
  smsThread?: "group" | "direct" | null;
};

function channelAccepted(result: ChannelDeliveryResult): boolean {
  return (
    result.status === "sent" ||
    result.status === "queued" ||
    result.status === "delivered"
  );
}

/** True when at least one channel accepted or queued the document. */
export function deliveredSomewhere(delivery: DocumentDelivery): boolean {
  return channelAccepted(delivery.sms) || channelAccepted(delivery.email);
}

/**
 * One-line, plain-language delivery summary for the agent to relay.
 * The agent is instructed never to claim a channel this string does not claim.
 */
export function describeDelivery(
  delivery: DocumentDelivery,
  customerName: string,
): string {
  const parts: string[] = [];

  if (delivery.email.status === "sent" || delivery.email.status === "delivered") {
    parts.push(`emailed to ${customerName}`);
  } else if (delivery.email.status === "queued") {
    parts.push(
      `email queued${delivery.email.reason ? ` (${delivery.email.reason})` : ""}`,
    );
  } else if (delivery.email.status === "failed") parts.push("email FAILED");

  if (delivery.sms.status === "sent" || delivery.sms.status === "delivered") {
    const thread =
      delivery.smsThread === "group"
        ? " in your Village group chat (Open in Messages)"
        : delivery.smsThread === "direct"
          ? " as a 1:1 text (not the group chat)"
          : "";
    parts.push(`texted to ${customerName}${thread}`);
  } else if (delivery.sms.status === "failed") {
    parts.push(`text NOT delivered (${delivery.sms.reason})`);
  }

  if (parts.length === 0) {
    const why =
      delivery.sms.status === "sent" ||
      delivery.email.status === "sent" ||
      delivery.email.status === "queued"
        ? "unknown"
        : ("reason" in delivery.sms && delivery.sms.reason
            ? delivery.sms.reason
            : "reason" in delivery.email
              ? delivery.email.reason
              : "unknown");
    return `NOT delivered to the customer (${why}). The link above still works if you want to share it yourself.`;
  }

  return parts.join("; ");
}

export type ParsedToolDelivery = {
  accepted: boolean;
  channel: "sms" | "email";
  status: "queued" | "sent" | "delivered" | "failed" | "unknown";
  errorReason: string | null;
  recipient: string | null;
  amountCents: number | null;
};

function parseAmountCents(text: string): number | null {
  const match = text.match(/Total:\s*\$([0-9,]+(?:\.[0-9]{1,2})?)/i);
  if (!match?.[1]) return null;
  const dollars = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(dollars)) return null;
  return Math.round(dollars * 100);
}

function deliveryLine(text: string): string {
  const match = text.match(/Delivery:\s*(.+)/i);
  return match?.[1]?.trim() ?? "";
}

/**
 * Parse the send_quote / send_invoice tool contract.
 * Only treats a channel as accepted when Delivery says emailed, texted, or email queued.
 */
export function parseDocumentToolDelivery(result: string): ParsedToolDelivery | null {
  const text = result.trim();
  if (!text) return null;

  const line = deliveryLine(text);
  const amountCents = parseAmountCents(text);

  const emailed = line.match(/emailed to\s+([^;]+)/i);
  const texted = line.match(/texted to\s+(.+?)(?:\s+in |\s+as |;|$)/i);
  const emailQueued = line.match(/email queued(?:\s*\(([^)]+)\))?/i);
  const smsFailed = line.match(/text NOT delivered(?:\s*\(([^)]+)\))?/i);
  const emailFailed = /email FAILED/i.test(line);

  if (emailed?.[1]) {
    return {
      accepted: true,
      channel: "email",
      status: "sent",
      errorReason: null,
      recipient: emailed[1].trim(),
      amountCents,
    };
  }
  if (texted?.[1]) {
    return {
      accepted: true,
      channel: "sms",
      status: "sent",
      errorReason: null,
      recipient: texted[1].trim(),
      amountCents,
    };
  }
  if (emailQueued) {
    return {
      accepted: true,
      channel: "email",
      status: "queued",
      errorReason: emailQueued[1]?.trim() ?? null,
      recipient: null,
      amountCents,
    };
  }

  if (smsFailed || emailFailed || /NOT delivered to the customer/i.test(text)) {
    return {
      accepted: false,
      channel: smsFailed ? "sms" : "email",
      status: "failed",
      errorReason: smsFailed?.[1]?.trim() ?? null,
      recipient: null,
      amountCents,
    };
  }

  return null;
}
