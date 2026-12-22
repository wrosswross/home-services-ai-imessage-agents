// Server-side quote/invoice SMS body: trim, max length, and keep the
// canonical public document link exactly once. Never log the body text.

import {
  invoiceEmailOpening,
  quoteTextOpening,
  receiptTextOpening,
} from "@/lib/documents/document-email-opening";

export const DOCUMENT_SMS_MAX_LENGTH = 480;

export type DocumentSmsKind = "quote" | "invoice";

export class DocumentSmsBodyError extends Error {
  readonly status = 400;
  readonly code:
    | "empty_message"
    | "sms_body_too_long"
    | "missing_document_link";

  constructor(
    code: DocumentSmsBodyError["code"],
    message: string,
  ) {
    super(message);
    this.name = "DocumentSmsBodyError";
    this.code = code;
  }
}

const DOCUMENT_LINK_RE: Record<DocumentSmsKind, RegExp> = {
  quote: /https?:\/\/[^\s]+\/quotes\/[A-Za-z0-9_-]+|\/quotes\/[A-Za-z0-9_-]+/gi,
  invoice:
    /https?:\/\/[^\s]+\/invoices\/[A-Za-z0-9_-]+|\/invoices\/[A-Za-z0-9_-]+/gi,
};

function collapseCanonicalUrl(body: string, publicUrl: string): string {
  const first = body.indexOf(publicUrl);
  if (first === -1) return body;
  const before = body.slice(0, first + publicUrl.length);
  const after = body.slice(first + publicUrl.length).split(publicUrl).join("");
  return `${before}${after}`.replace(/[ \t]{2,}/g, " ").replace(/ +\n/g, "\n").trim();
}

/**
 * The default text sent with a quote or invoice PDF; the public link follows
 * in its own message. Invoice and receipt texts open like their emails: no customer name, no closing "Thank you for your business!". The
 * receipt and quote texts name the business first ("Thank you from ...",
 * "... sent you a quote") because they come from the shared number.
 */
export function defaultDocumentSmsCaption(input: {
  kind: DocumentSmsKind;
  customerName: string;
  /**
   * For a receipt, what the customer paid: the total plus any tip. For an
   * automatic charge's receipt, exactly what the card was charged.
   */
  formattedTotal: string;
  invoiceNumber?: string;
  isReceipt?: boolean;
  /** invoiceServiceLabel(): the plan title or the document's services, if named. */
  service?: string | null;
  /**
   * Set for a receipt of an automatic card charge: the card's last 4, or null
   * when Village didn't send it. Absent for every other receipt.
   */
  chargedCardLast4?: string | null;
  /** The business, named first in every quote, invoice and receipt text. */
  businessName?: string;
}): string {
  if (input.kind === "quote") {
    return quoteTextOpening({
      businessName: input.businessName,
      service: input.service ?? null,
      formattedTotal: input.formattedTotal,
    });
  }
  const service = input.service ?? null;
  if (input.isReceipt && input.chargedCardLast4 !== undefined) {
    const card = input.chargedCardLast4
      ? `your card ending in ${input.chargedCardLast4}`
      : "your card on file";
    // Every business texts from one shared number, so who charged comes first.
    const business = input.businessName?.trim() || "Your provider";
    const forService = service ? ` for ${service}` : "";
    return `${business} charged ${input.formattedTotal} to ${card}${forService}. Thank you.`;
  }
  if (input.isReceipt) {
    return receiptTextOpening({
      businessName: input.businessName,
      formattedAmount: input.formattedTotal,
      service,
    });
  }
  // The link follows, so the opening ends in a colon instead of a period.
  return invoiceEmailOpening({
    businessName: input.businessName ?? null,
    service,
  }).replace(/\.$/, ":");
}

/**
 * Ensure an edited SMS keeps the canonical public URL exactly once.
 * Callers must not log `editedBody` or the returned string.
 */
export function resolveEditedDocumentSmsBody(input: {
  kind: DocumentSmsKind;
  publicUrl: string;
  editedBody: string;
}): string {
  const publicUrl = input.publicUrl.trim();
  const placeholder = input.kind === "quote" ? "[Quote link]" : "[Invoice link]";
  let body = input.editedBody.trim();
  if (!body) {
    throw new DocumentSmsBodyError("empty_message", "SMS body cannot be empty");
  }
  if (!publicUrl) {
    throw new DocumentSmsBodyError(
      "missing_document_link",
      "Document link is missing",
    );
  }

  body = body.split(placeholder).join(publicUrl);
  body = body.replace(DOCUMENT_LINK_RE[input.kind], publicUrl);
  if (!body.includes(publicUrl)) {
    body = `${body} ${publicUrl}`.trim();
  }
  body = collapseCanonicalUrl(body, publicUrl);

  if (!body) {
    throw new DocumentSmsBodyError("empty_message", "SMS body cannot be empty");
  }
  if (body.length > DOCUMENT_SMS_MAX_LENGTH) {
    throw new DocumentSmsBodyError(
      "sms_body_too_long",
      `SMS body must be ${DOCUMENT_SMS_MAX_LENGTH} characters or fewer`,
    );
  }
  return body;
}

export function documentSmsContainsPublicUrl(
  body: string,
  publicUrl: string,
): boolean {
  const url = publicUrl.trim();
  return url.length > 0 && body.includes(url);
}
