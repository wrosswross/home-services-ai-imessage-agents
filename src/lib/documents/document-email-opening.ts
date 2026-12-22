// First line of the invoice and receipt emails a customer gets:
// open with a thank-you. No customer name: we often only have the full name,
// which reads insincere in a thank-you. "We" and the business name are the
// business, never Village.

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

/**
 * The receipt text: "Thank you from Greenline Lawn Care. We received your
 * payment of $85.00 for Lawn mowing." Every business texts from one shared
 * number, so the text names the business where the email doesn't need to
 *. Without a business name it falls back to the email line.
 */
export function receiptTextOpening(input: {
  businessName: string | null | undefined;
  formattedAmount: string;
  service: string | null;
}): string {
  const business = input.businessName?.trim();
  if (!business) return receiptEmailOpening(input);
  const forService = input.service ? ` for ${input.service}` : "";
  return `Thank you from ${business}. We received your payment of ${input.formattedAmount}${forService}.`;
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
 * The quote text: "Greenline Lawn Care sent you a quote for
 * House wash: $150.00", then the link. Every business texts from one shared
 * number, so the business comes first. No customer name. Without a service:
 * "Greenline Lawn Care sent you a quote: $150.00".
 */
export function quoteTextOpening(input: {
  businessName: string | null | undefined;
  service: string | null;
  formattedTotal: string;
}): string {
  const business = input.businessName?.trim() || "Your provider";
  const forService = input.service ? ` for ${input.service}` : "";
  return `${business} sent you a quote${forService}: ${input.formattedTotal}`;
}
