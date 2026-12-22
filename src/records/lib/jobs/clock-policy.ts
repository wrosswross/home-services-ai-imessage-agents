import { resolveProviderPlan, type ProviderPlanInput } from "@/records/lib/tier/features";

export type JobDayClockMode = "inherit" | "on" | "off";

export const CLOCK_PLAN_FORBIDDEN = "Job clocking is not available on this plan";

/**
 * Student, Pro (GROWTH/SCALE), and beta full-access plans may enable clocking.
 * Lite (stored FREE) never can, even if a preference or JobDay override is on.
 */
export function isJobClockPlanEligible(input: ProviderPlanInput): boolean {
  return resolveProviderPlan(input) !== "FREE";
}

/** Lite (and unpaid students on FREE) cannot force clocking on for a JobDay. */
export function isClockModeOnForbidden(
  plan: ProviderPlanInput,
  clockMode: JobDayClockMode | undefined,
): boolean {
  return clockMode === "on" && !isJobClockPlanEligible(plan);
}

export function resolveEffectiveClockEnabled(input: {
  plan: ProviderPlanInput;
  jobClockEnabled: boolean;
  clockMode: JobDayClockMode;
}): boolean {
  if (!isJobClockPlanEligible(input.plan)) return false;
  if (input.clockMode === "off") return false;
  if (input.clockMode === "on") return true;
  return input.jobClockEnabled;
}
