/**
 * Interprets public.provider_profiles.crew_pay_visibility for crew-facing
 * agent tools (crew_dm / team_group). Mirror of village's
 * src/lib/crew/pay-visibility.ts: keep semantics in sync.
 *
 * - hidden: no pay or job total in tool output
 * - own_pay (default): own compensation only (not job quoted total / revenue)
 * - own_pay_and_total: own pay + job quoted/customer total
 *
 * Revenue / margin tools must never be composed into crew modes.
 */

export const CREW_PAY_VISIBILITY_VALUES = [
  "hidden",
  "own_pay",
  "own_pay_and_total",
] as const;

export type CrewPayVisibilityValue = (typeof CREW_PAY_VISIBILITY_VALUES)[number];

export const DEFAULT_CREW_PAY_VISIBILITY: CrewPayVisibilityValue = "own_pay";

export function normalizeCrewPayVisibility(
  value: string | null | undefined,
): CrewPayVisibilityValue {
  if (
    value === "hidden" ||
    value === "own_pay" ||
    value === "own_pay_and_total"
  ) {
    return value;
  }
  return DEFAULT_CREW_PAY_VISIBILITY;
}

export function canSeeOwnPay(visibility: string | null | undefined): boolean {
  const v = normalizeCrewPayVisibility(visibility);
  return v === "own_pay" || v === "own_pay_and_total";
}

/** Job quoted/customer total (Booking.quoted_amount_cents). Not margin. */
export function canSeeJobTotal(visibility: string | null | undefined): boolean {
  return normalizeCrewPayVisibility(visibility) === "own_pay_and_total";
}

/** Modes where schedule tools must respect crew pay visibility. */
export function isCrewFacingMode(mode: string | null | undefined): boolean {
  return mode === "crew_dm" || mode === "team_group";
}
