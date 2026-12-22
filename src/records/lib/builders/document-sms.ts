import { formatMoney } from "@/records/lib/format/money";
import { quoteTextOpening } from "@/records/lib/invoices/email-opening";

/** Matches the messaging side DocumentSendRequestSchema smsBody max. */
export const DOCUMENT_SMS_MAX_LENGTH = 480;

export type DocumentSendChannel = "sms" | "email";

export type DocumentSmsKind = "quote" | "invoice";

export type DocumentSmsTokens = {
  customerName: string;
  businessName: string;
  documentLink: string;
  invoiceNumber?: string;
  /** Quote: invoiceServiceLabel() of its lines ("A", "A and B", "A and more"). */
  service?: string | null;
  /** Quote: the total in cents. Missing shows "[Total]" so a send blocks. */
  totalCents?: number | null;
};

// Business first (shared number), the service, the total, then
// the link. No customer name.
const QUOTE_DEFAULT = "[Business] sent you a quote for [Service]: [Total]\n[Quote link]";
const INVOICE_DEFAULT =
  "Hi [Customer], here is invoice [Number] from [Business]. Village will send a receipt after payment.\n[Invoice link]";

export function defaultDocumentSmsTemplate(kind: DocumentSmsKind): string {
  return kind === "quote" ? QUOTE_DEFAULT : INVOICE_DEFAULT;
}

/** Render placeholders. Unresolved tokens stay visible so submit can block. */
export function renderDocumentSmsTemplate(
  kind: DocumentSmsKind,
  tokens: DocumentSmsTokens,
): string {
  const customer = tokens.customerName.trim() || "[Customer]";
  const business = tokens.businessName.trim() || "[Business]";
  const link = tokens.documentLink.trim();
  if (kind === "quote") {
    const total =
      typeof tokens.totalCents === "number" ? formatMoney(tokens.totalCents) : "[Total]";
    const opening = quoteTextOpening({
      businessName: business,
      service: tokens.service?.trim() || null,
      formattedTotal: total,
    });
    return `${opening}\n${link || "[Quote link]"}`;
  }
  return INVOICE_DEFAULT.replace("[Customer]", customer)
    .replace("[Business]", business)
    .replace("[Number]", tokens.invoiceNumber?.trim() || "[Number]")
    .replace("[Invoice link]", link || "[Invoice link]");
}

export function documentSmsHasUnresolvedPlaceholder(body: string): boolean {
  return /\[[^\]]+\]/.test(body);
}

export function documentSmsLinkPlaceholder(kind: DocumentSmsKind): string {
  return kind === "quote" ? "[Quote link]" : "[Invoice link]";
}

/**
 * Absolute public document URL from a saved token or returned publicUrl.
 * Origin is required so callers never read `window` inside this helper.
 */
export function resolvePublicDocumentUrl(input: {
  kind: DocumentSmsKind;
  token?: string | null;
  publicUrl?: string | null;
  origin: string;
}): string {
  const origin = input.origin.trim().replace(/\/+$/, "");
  const explicit = input.publicUrl?.trim() ?? "";
  if (explicit) {
    if (/^https?:\/\//i.test(explicit)) return explicit.replace(/\/+$/, "");
    if (!origin) return "";
    return `${origin}${explicit.startsWith("/") ? explicit : `/${explicit}`}`;
  }
  const token = input.token?.trim() ?? "";
  if (!token || !origin) return "";
  return `${origin}/${input.kind === "quote" ? "quotes" : "invoices"}/${token}`;
}

const DOCUMENT_LINK_RE: Record<DocumentSmsKind, RegExp> = {
  quote: /https?:\/\/[^\s]+\/quotes\/[A-Za-z0-9_-]+|\/quotes\/[A-Za-z0-9_-]+/gi,
  invoice: /https?:\/\/[^\s]+\/invoices\/[A-Za-z0-9_-]+|\/invoices\/[A-Za-z0-9_-]+/gi,
};

function collapseCanonicalUrl(body: string, publicUrl: string): string {
  const first = body.indexOf(publicUrl);
  if (first === -1) return body;
  const before = body.slice(0, first + publicUrl.length);
  const after = body
    .slice(first + publicUrl.length)
    .split(publicUrl)
    .join("");
  return `${before}${after}`
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +\n/g, "\n")
    .trim();
}

/** iOS link previews unfurl when the URL is the last line, not mid-sentence. */
export function placeDocumentUrlLastOnOwnLine(body: string, publicUrl: string): string {
  const url = publicUrl.trim();
  if (!url) return body;
  const without = body
    .split(url)
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/:\s*\./g, ".")
    .replace(/ +: */g, ". ")
    .replace(/ +\./g, ".")
    .replace(/^\.\s*/g, "")
    .replace(/\s+\n/g, "\n")
    .replace(/\s+and$/i, "")
    .trim()
    .replace(/[:.]+$/g, (match) => (match.includes(".") ? "." : ""));
  const cleaned = without.trim();
  if (!cleaned) return url;
  return `${cleaned}\n${url}`;
}

/**
 * Render the SMS that is sent once a token/publicUrl exists.
 * Preserves provider edits and inserts the canonical public document link
 * exactly once. Never log or put this string in telemetry.
 */
export function resolveDocumentSmsBody(input: {
  kind: DocumentSmsKind;
  customerName: string;
  businessName: string;
  invoiceNumber?: string;
  service?: string | null;
  totalCents?: number | null;
  publicUrl: string;
  editedBody?: string | null;
}): string {
  const publicUrl = input.publicUrl.trim();
  const edited = input.editedBody?.trim() ?? "";
  const placeholder = documentSmsLinkPlaceholder(input.kind);
  let body = edited
    ? edited
    : renderDocumentSmsTemplate(input.kind, {
        customerName: input.customerName,
        businessName: input.businessName,
        documentLink: publicUrl,
        invoiceNumber: input.invoiceNumber,
        service: input.service,
        totalCents: input.totalCents,
      });

  if (!publicUrl) return body;

  body = body.split(placeholder).join(publicUrl);
  body = body.replace(DOCUMENT_LINK_RE[input.kind], publicUrl);
  if (!body.includes(publicUrl)) {
    body = `${body.trim()}\n${publicUrl}`.trim();
  }
  return placeDocumentUrlLastOnOwnLine(collapseCanonicalUrl(body, publicUrl), publicUrl);
}

export type DocumentSendRequestBody = {
  conversationId: string | null;
  smsBody?: string;
  channels?: DocumentSendChannel[];
  requestReviewOnPaid?: boolean;
};

export function documentSendChannels(input: {
  smsEnabled: boolean;
  emailEnabled: boolean;
  channels?: readonly DocumentSendChannel[];
}): DocumentSendChannel[] {
  if (input.channels && input.channels.length > 0) {
    const unique: DocumentSendChannel[] = [];
    for (const channel of input.channels) {
      if ((channel === "sms" || channel === "email") && !unique.includes(channel)) {
        unique.push(channel);
      }
    }
    return unique;
  }
  const selected: DocumentSendChannel[] = [];
  if (input.smsEnabled) selected.push("sms");
  if (input.emailEnabled) selected.push("email");
  return selected;
}

/**
 * Build the canonical send JSON. Include `smsBody` only when SMS is selected.
 * Never include the raw body in telemetry.
 */
export function buildDocumentSendRequestBody(input: {
  conversationId?: string | null;
  smsEnabled: boolean;
  emailEnabled?: boolean;
  smsBody?: string | null;
  channels?: readonly DocumentSendChannel[];
  requestReviewOnPaid?: boolean;
}): DocumentSendRequestBody {
  const channels = documentSendChannels({
    smsEnabled: input.smsEnabled,
    emailEnabled: input.emailEnabled ?? true,
    channels: input.channels,
  });
  const body: DocumentSendRequestBody = {
    conversationId: input.conversationId?.trim() || null,
  };
  if (channels.length > 0) body.channels = channels;
  if (channels.includes("sms")) {
    const trimmed = input.smsBody?.trim() ?? "";
    if (trimmed) body.smsBody = trimmed.slice(0, DOCUMENT_SMS_MAX_LENGTH);
  }
  if (typeof input.requestReviewOnPaid === "boolean") {
    body.requestReviewOnPaid = input.requestReviewOnPaid;
  }
  return body;
}

function asSendChannel(value: unknown): DocumentSendChannel | null {
  return value === "sms" || value === "email" ? value : null;
}

/** Parse a Village/inbox send body for BFF forwarding. Does not log smsBody. */
export function parseDocumentSendForwardFields(raw: unknown): {
  conversationId: string | null;
  smsBody?: string;
  channels?: DocumentSendChannel[];
  bookingId?: string;
  requestReviewOnPaid?: boolean;
} {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const conversationId =
    typeof record.conversationId === "string" && record.conversationId.trim()
      ? record.conversationId.trim()
      : null;
  const channels = Array.isArray(record.channels)
    ? documentSendChannels({
        smsEnabled: false,
        emailEnabled: false,
        channels: record.channels
          .map(asSendChannel)
          .filter((channel): channel is DocumentSendChannel => channel !== null),
      })
    : undefined;
  const smsRaw = typeof record.smsBody === "string" ? record.smsBody.trim() : "";
  const bookingId =
    typeof record.bookingId === "string" && record.bookingId.trim()
      ? record.bookingId.trim()
      : undefined;
  const requestReviewOnPaid =
    typeof record.requestReviewOnPaid === "boolean" ? record.requestReviewOnPaid : undefined;
  return {
    conversationId,
    ...(smsRaw ? { smsBody: smsRaw.slice(0, DOCUMENT_SMS_MAX_LENGTH) } : {}),
    ...(channels && channels.length > 0 ? { channels } : {}),
    ...(bookingId ? { bookingId } : {}),
    ...(requestReviewOnPaid !== undefined ? { requestReviewOnPaid } : {}),
  };
}

export function commsDocumentSendBody(fields: {
  conversationId: string | null;
  smsBody?: string;
  channels?: DocumentSendChannel[];
  requestReviewOnPaid?: boolean;
}): Record<string, unknown> {
  return {
    conversationId: fields.conversationId,
    ...(fields.smsBody ? { smsBody: fields.smsBody } : {}),
    ...(fields.channels && fields.channels.length > 0 ? { channels: fields.channels } : {}),
    ...(typeof fields.requestReviewOnPaid === "boolean"
      ? { requestReviewOnPaid: fields.requestReviewOnPaid }
      : {}),
    // Every send through here is the owner's own (the dashboard's Send, or a
    // send they approved in the Claude connector): their delivery
    // toggles cover automated messages only. Opt-outs still apply in comms.
    ownerRequested: true,
  };
}
