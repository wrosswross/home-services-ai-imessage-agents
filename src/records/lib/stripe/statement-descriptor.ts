// Derives a card-statement descriptor from a provider's business name.
//
// Stripe statement descriptors are what a homeowner sees on their card/bank
// statement after paying. Setting a sensible default up front (instead of
// leaving it blank) means charges read like "JANES LAWN CARE" rather than a
// generic platform name, which cuts down on confused chargebacks.
//
// Stripe's constraints (see the Merchant Configuration docs):
//  - 5–22 characters long
//  - must contain at least one letter
//  - cannot contain any of: < > \ ' " *
//  - should reflect the business so it isn't flagged as a mismatch
const FORBIDDEN_CHARS = /[<>\\'"*]/g;

export function deriveStatementDescriptor(businessName: string | null | undefined): string | null {
  if (!businessName) return null;

  // Drop the characters Stripe forbids outright, then collapse any runs of
  // whitespace so we don't waste descriptor length on padding.
  const cleaned = businessName
    .replace(FORBIDDEN_CHARS, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 22)
    .trim();

  // Too short or letter-less descriptors are rejected by Stripe, so fall back
  // to "no descriptor" and let Stripe use its own default instead.
  if (cleaned.length < 5) return null;
  if (!/[a-zA-Z]/.test(cleaned)) return null;

  return cleaned;
}
