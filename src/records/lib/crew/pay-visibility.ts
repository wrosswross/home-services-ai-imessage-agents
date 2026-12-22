/**
 * Interprets ProviderProfile.crewPayVisibility for crew-facing surfaces.
 *
 * Values (Prisma enum CrewPayVisibility):
 * - hidden: no pay or job total
 * - own_pay (default): crew member's compensation only
 * - own_pay_and_total: own pay plus the job's quoted/customer total
 *
 * Revenue, margin, and other crew members' pay stay provider-only regardless.
 *
 * E3 assignment SMS: call `canSeeOwnPay` (or `shouldIncludeOwnPayInAssignmentMessage`)
 * before appending the compensation line.
 */

export const CREW_PAY_VISIBILITY_VALUES = [
  "hidden",
  "own_pay",
  "own_pay_and_total",
] as const;

export type CrewPayVisibilityValue = (typeof CREW_PAY_VISIBILITY_VALUES)[number];

/** Matches Prisma / DB default when unset or unrecognized. */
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

/** Crew may see their own compensation (dispatch payAmountCents). */
export function canSeeOwnPay(
  visibility: string | null | undefined,
): boolean {
  const v = normalizeCrewPayVisibility(visibility);
  return v === "own_pay" || v === "own_pay_and_total";
}

/**
 * Crew may see the job's customer/quoted total (Booking.quotedAmountCents).
 * Never treat this as permission to show margin or other members' pay.
 */
export function canSeeJobTotal(
  visibility: string | null | undefined,
): boolean {
  return normalizeCrewPayVisibility(visibility) === "own_pay_and_total";
}

/**
 * E3 helper: include the assignment SMS pay line only when own pay is allowed.
 * Job revenue / margin must never be put in that SMS from this helper.
 */
export function shouldIncludeOwnPayInAssignmentMessage(
  visibility: string | null | undefined,
): boolean {
  return canSeeOwnPay(visibility);
}

export type CrewVisibleMoney = {
  /** Member's locked-in compensation for this dispatch, or null when hidden. */
  ownPayCents: number | null;
  /** Job quoted/customer total, or null when not allowed. */
  jobTotalCents: number | null;
};

/** Filter money fields for a crew-facing API / UI payload. */
export function filterCrewVisibleMoney(
  visibility: string | null | undefined,
  fields: { ownPayCents: number | null; jobTotalCents: number | null },
): CrewVisibleMoney {
  return {
    ownPayCents: canSeeOwnPay(visibility) ? fields.ownPayCents : null,
    jobTotalCents: canSeeJobTotal(visibility) ? fields.jobTotalCents : null,
  };
}
