// First line of the invoice and receipt emails a customer gets:
// open with a thank-you. No customer name: we often only have the full name,
// which reads insincere in a thank-you. "We" and the business name are the
// business, never Village. Mirrors the messaging side
// src/lib/documents/document-email-opening.ts, which sends the rest.

import { formatMoney } from "@/records/lib/format/money";

type ServiceLine = {
  name: string;
  type?: string | null;
  parentLineItemId?: string | null;
};

// Owner-typed names can end in a period; the opening adds its own.
const clean = (name: string | null | undefined): string | null =>
  name?.replace(/[.\s]+$/, "").trim() || null;

// Credits, add-ons and sub-services are not services of their own.
const NOT_A_SERVICE = new Set(["credit", "addon", "subservice"]);

/**
 * The plan's title for a plan visit, else the invoice's services: one name,
 * "House wash and Roof wash" for two, "House wash and more" for three or more.
 * Null when nothing is named.
 */
export function invoiceServiceLabel(input: {
  planTitle?: string | null;
  lineItems: ServiceLine[];
}): string | null {
  const plan = clean(input.planTitle);
  if (plan) return plan;
  // Add-ons, sub-services and credits hang off the main service; skip them so
  // "for Gutter add-on" or "for Loyalty credit" never leads the email.
  const named = input.lineItems.filter((li) => clean(li.name));
  const services: string[] = [];
  for (const li of named) {
    if (li.parentLineItemId || NOT_A_SERVICE.has(li.type ?? "")) continue;
    const name = clean(li.name)!;
    // The same service billed twice is still one service.
    if (!services.some((s) => s.toLowerCase() === name.toLowerCase())) services.push(name);
  }
  if (services.length === 0) {
    return clean(named.find((li) => li.type !== "credit")?.name);
  }
  if (services.length === 1) return services[0]!;
  if (services.length === 2) return `${services[0]} and ${services[1]}`;
  return `${services[0]} and more`;
}

/** "Thank you. We received your payment of $85.00 for Lawn mowing." */
export function receiptEmailOpening(input: {
  formattedAmount: string;
  service: string | null;
}): string {
  const forService = input.service ? ` for ${input.service}` : "";
  return `Thank you. We received your payment of ${input.formattedAmount}${forService}.`;
}

/** "Thank you for choosing Greenline Lawn Care. Here's your invoice for Lawn mowing." */
export function invoiceEmailOpening(input: {
  businessName: string | null;
  service: string | null;
}): string {
  const business = input.businessName?.trim() || "us";
  const forService = input.service ? ` for ${input.service}` : "";
  return `Thank you for choosing ${business}. Here's your invoice${forService}.`;
}

/**
 * A paid invoice's subject: "Receipt from Greenline Lawn Care for $170.00",
 * what was paid, tip included. Customer-facing, so no customer name; cents
 * always, like the "$170.00" in the body. Mirrors the messaging side
 * buildDocumentEmailSubject.
 */
export function receiptEmailSubject(input: { businessName: string; paidCents: number }): string {
  const business = input.businessName.trim() || "your provider";
  return `Receipt from ${business} for ${formatMoney(input.paidCents)}`;
}

/** An unpaid invoice's subject: "Invoice from Greenline Lawn Care for $150.00". */
export function invoiceEmailSubject(input: { businessName: string; totalCents: number }): string {
  const business = input.businessName.trim() || "your provider";
  return `Invoice from ${business} for ${formatMoney(input.totalCents)}`;
}

/**
 * A quote's subject: "Quote from Greenline Lawn Care for $150.00". No customer
 * name; cents always. Mirrors the messaging side
 * buildDocumentEmailSubject.
 */
export function quoteEmailSubject(input: { businessName: string; totalCents: number }): string {
  const business = input.businessName.trim() || "your provider";
  return `Quote from ${business} for ${formatMoney(input.totalCents)}`;
}

/**
 * An unpaid invoice's second line: "Greenline Lawn Care sent you invoice
 * INV-0001 for $150.00." The business, not the owner's own name; callers pass the owner's name only when there is no business name.
 */
export function invoiceSentLine(input: {
  businessName: string;
  invoiceNumber: string;
  totalCents: number;
}): string {
  const business = input.businessName.trim() || "Your provider";
  return `${business} sent you invoice ${input.invoiceNumber} for ${formatMoney(input.totalCents)}.`;
}

/**
 * A paid invoice's second line: "Greenline Lawn Care sent you receipt INV-0001
 * for $150.00." With a tip: "... for $150.00 plus a $20.00 tip."
 */
export function receiptSentLine(input: {
  businessName: string;
  receiptNumber: string;
  totalCents: number;
  tipCents: number;
}): string {
  const business = input.businessName.trim() || "Your provider";
  const tip = input.tipCents > 0 ? ` plus a ${formatMoney(input.tipCents)} tip` : "";
  return `${business} sent you receipt ${input.receiptNumber} for ${formatMoney(input.totalCents)}${tip}.`;
}

/**
 * The quote text: "Greenline Lawn Care sent you a quote for
 * House wash: $150.00", then the link on its own line. Every business texts
 * from one shared number, so the business comes first; no customer name.
 * Without a service: "Greenline Lawn Care sent you a quote: $150.00".
 * Mirrors the messaging side quoteTextOpening.
 */
export function quoteTextOpening(input: {
  businessName: string;
  service: string | null;
  formattedTotal: string;
}): string {
  const forService = input.service ? ` for ${input.service}` : "";
  return `${input.businessName} sent you a quote${forService}: ${input.formattedTotal}`;
}
