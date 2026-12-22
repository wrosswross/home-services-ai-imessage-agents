import { resolveCrewPayCents } from "@/records/lib/crew/pay";

/**
 * Convert completed clock evidence into a payroll proposal. Callers persist
 * proposedHours / proposedPayAmountCents without touching hoursWorked or
 * payAmountCents.
 */
export function proposedHourlyFromClockMs(
  accumulatedActiveMs: number,
  rateCents: number | null | undefined,
): { proposedHours: number; proposedPayAmountCents: number | null } | null {
  if (accumulatedActiveMs <= 0) return null;
  const proposedHours = Math.round((accumulatedActiveMs / 3_600_000) * 100) / 100;
  const proposedPayAmountCents =
    rateCents == null
      ? null
      : resolveCrewPayCents({ payType: "hourly", rateCents }, { hoursWorked: proposedHours });
  return { proposedHours, proposedPayAmountCents };
}

export function snapshotHourlyRateCents(input: {
  approvedRateCents?: number | null;
  memberDefaultRateCents?: number | null;
}): number | null {
  return input.approvedRateCents ?? input.memberDefaultRateCents ?? null;
}
