// The monthly quote / invoice limit, as comms sees it. Every send path
// (send_quote / send_invoice, the "yes, send it" confirm, the Inbox send
// endpoints) goes through sendQuoteDocument / sendInvoiceDocument, which call
// assertDocumentWithinPlan before the draft flips to sent.
//
// The copy here is what Vinny works from when a limit stops a send. It is
// written to be said once, plainly: the work is safe, here is when it frees
// up, here is the paid option. No pressure and no repeat offer.

import {
  claimDocumentUsage,
  type DocumentUsageClaim,
  type PlanDocumentKind,
} from "@/lib/village/document-usage-client";

type Refusal = Extract<DocumentUsageClaim, { allowed: false }>;

export class DocumentLimitReachedError extends Error {
  readonly kind: PlanDocumentKind;
  readonly documentId: string;
  readonly used: number | null;
  readonly included: number | null;
  readonly resetsOn: string | null;

  constructor(kind: PlanDocumentKind, documentId: string, refusal: Refusal) {
    super(`Monthly ${kind} limit reached. The ${kind} is saved as a draft.`);
    this.name = "DocumentLimitReachedError";
    this.kind = kind;
    this.documentId = documentId;
    this.used = refusal.used;
    this.included = refusal.included;
    this.resetsOn = refusal.resetsOn;
  }
}

/** Counts a draft against the owner's month, or throws DocumentLimitReachedError. */
export async function assertDocumentWithinPlan(
  tenantId: string,
  kind: PlanDocumentKind,
  documentId: string,
): Promise<void> {
  const claim = await claimDocumentUsage({ providerProfileId: tenantId, kind, documentId });
  if (!claim.allowed) throw new DocumentLimitReachedError(kind, documentId, claim);
}

/** "Dec 1". Usage months start on a calendar date, so UTC is the honest read. */
export function formatResetDate(resetsOn: string | null): string | null {
  if (!resetsOn) return null;
  const date = new Date(resetsOn);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function includedPhrase(err: DocumentLimitReachedError): string {
  return err.included === null
    ? `this month's ${err.kind}s on Free are used up`
    : `Free includes ${err.included} ${err.kind}s a month and they are used up`;
}

/**
 * Tool result for the model. FAILED-shaped so Vinny never claims the send,
 * with the facts and the one gentle offer he is allowed to make.
 */
export function documentLimitToolResult(
  err: DocumentLimitReachedError,
  doc: { customerName?: string | null; token?: string | null },
): string {
  const who = doc.customerName?.trim();
  const reset = formatResetDate(err.resetsOn);
  return [
    `FAILED: NOT SENT. Monthly ${err.kind} limit: ${includedPhrase(err)}.`,
    `${who ? `${who}'s ${err.kind}` : `The ${err.kind}`} is saved as a draft. Nothing is lost.`,
    reset ? `Resets on ${reset}.` : null,
    doc.token ? `Token: ${doc.token}` : null,
    "Tell the owner in one or two short sentences: it is saved, it can go out" +
      (reset ? ` when the month resets on ${reset}` : " when the month resets") +
      ", or today on Lite (unlimited quotes and invoices). Ask once if they want the Lite link." +
      " Only call get_billing_link (action lite) after they say yes. If they say no, drop it and do not offer again.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** What the owner reads when a confirmed send is stopped without a model turn. */
export function documentLimitOwnerText(
  err: DocumentLimitReachedError,
  customerName?: string | null,
): string {
  const who = customerName?.trim();
  const reset = formatResetDate(err.resetsOn);
  const saved = who
    ? `I saved ${who}'s ${err.kind} as a draft but didn't send it`
    : `I saved that ${err.kind} as a draft but didn't send it`;
  const why =
    err.included === null
      ? `this month's ${err.kind}s on Free are used up`
      : `Free covers ${err.included} ${err.kind}s a month and you've used them`;
  const when = reset ? `It can go out on ${reset} when they reset` : "It can go out when they reset";
  return `${saved}: ${why}. ${when}, or today on Lite, which has no limit. Want the link for Lite?`;
}
