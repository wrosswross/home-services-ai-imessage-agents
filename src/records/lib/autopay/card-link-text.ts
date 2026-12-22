/**
 * The text that carries a save-a-card link to a homeowner (Vinny's
 * lock-standing-plan; the failed-charge text reuses it).
 * Village writes the copy so the business and plan names come from Village's
 * own rows. Plain words, one ask, no dashes, no reply keywords.
 */
export function cardLinkText(input: {
  businessName: string;
  planName: string;
  url: string;
}): string {
  return (
    `${input.businessName}: to pay for your ${input.planName} plan automatically ` +
    `after each visit, you can save a card here: ${input.url}`
  );
}
