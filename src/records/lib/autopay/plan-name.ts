/** What a plan with no title or service is called: "my recurring service plan". */
const UNNAMED_PLAN = "recurring";

/**
 * The plan name the autopay terms ("my {planName} service plan"), the card
 * page, the card link text ("your {planName} plan") and the turn-off page
 * ("your {plan} plan?") all use, so the stored consent reads exactly like the
 * page the customer saw. Those all say "plan" after the name, so a trailing
 * "plan" (or "service plan") in the owner's title is dropped: never
 * "your Weekly mowing plan plan".
 */
export function autopayPlanName(plan: {
  title: string | null | undefined;
  providerService: { name: string } | null | undefined;
}): string {
  return (
    withoutTrailingPlan(plan.title) ||
    withoutTrailingPlan(plan.providerService?.name) ||
    UNNAMED_PLAN
  );
}

/**
 * The same name standing on its own (renewal texts and the renewals review):
 * "Mowing", or for an unnamed plan "Recurring service plan", so the ask reads
 * "Your recurring service plan" like the terms it renews under. Built on
 * autopayPlanName, so it never ends in "plan plan" either.
 */
export function planNameLabel(plan: {
  title: string | null | undefined;
  providerService: { name: string } | null | undefined;
}): string {
  return standalonePlanName(autopayPlanName(plan));
}

/**
 * planNameLabel for a name autopayPlanName already gave (the card step only
 * carries that one): "Weekly mowing", or "Recurring service plan".
 */
export function standalonePlanName(autopayName: string): string {
  return autopayName === UNNAMED_PLAN ? "Recurring service plan" : autopayName;
}

const withoutTrailingPlan = (name: string | null | undefined): string =>
  (name ?? "")
    .trim()
    .replace(/^(?:service\s+)?plan$/i, "")
    .replace(/(?:\s+service)?\s+plan$/i, "")
    .trim();
