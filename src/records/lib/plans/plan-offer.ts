import { z } from "zod";

import type { AgreementRecurrenceInput } from "@/records/lib/service-agreements/types";

/**
 * How a plan is sold (leads and plans spec, decisions 10 to 13): one cadence,
 * a price per visit and an optional season. The same shape rides on a Present
 * option (the door), on `Quote.planOffer` (a quote's "Offer as a plan") and on
 * a sign-up session (a quote yes or Vinny's text), so every way in ends in
 * the same sign-up steps and the same ServiceAgreement.
 */

/** The plan builder's cadences (AGREEMENT_CADENCE_OPTIONS), minus one-time. */
export const PLAN_CADENCES = [
  "weekly",
  "every_2_weeks",
  "every_3_weeks",
  "every_4_weeks",
  "monthly",
] as const;
export type PlanCadence = (typeof PLAN_CADENCES)[number];

const month = z.number().int().min(1).max(12);

/** Cadence and season. On a Present option the price is the option's total. */
export const planCadenceSpecSchema = z
  .object({
    frequency: z.enum(PLAN_CADENCES),
    seasonStartMonth: month.nullable().default(null),
    seasonEndMonth: month.nullable().default(null),
  })
  .refine((v) => (v.seasonStartMonth == null) === (v.seasonEndMonth == null), {
    message: "Pick both season months or neither",
    path: ["seasonStartMonth"],
  });
export type PlanCadenceSpec = z.infer<typeof planCadenceSpecSchema>;

/** The least a plan visit can cost ($1), matching planOfferSchema. */
export const PLAN_MIN_PRICE_CENTS = 100;

/** `Quote.planOffer` and a sign-up session's offer: the spec plus its price. */
export const planOfferSchema = z
  .object({
    frequency: z.enum(PLAN_CADENCES),
    pricePerVisitCents: z.number().int().min(PLAN_MIN_PRICE_CENTS).max(10_000_000),
    seasonStartMonth: month.nullable().default(null),
    seasonEndMonth: month.nullable().default(null),
  })
  .refine((v) => (v.seasonStartMonth == null) === (v.seasonEndMonth == null), {
    message: "Pick both season months or neither",
    path: ["seasonStartMonth"],
  });
export type PlanOffer = z.infer<typeof planOfferSchema>;

/** Parse a stored offer (JSON column or snapshot); anything malformed is no offer. */
export function parsePlanOffer(value: unknown): PlanOffer | null {
  const parsed = planOfferSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function isSeasonalSpec(
  spec: Pick<PlanCadenceSpec, "seasonStartMonth" | "seasonEndMonth">,
): boolean {
  return spec.seasonStartMonth != null && spec.seasonEndMonth != null;
}

/** Whether a 1-based month falls in the season (seasons may wrap, e.g. Nov to Mar). */
export function monthInSeason(
  monthOfYear: number,
  spec: Pick<PlanCadenceSpec, "seasonStartMonth" | "seasonEndMonth">,
): boolean {
  const { seasonStartMonth: start, seasonEndMonth: end } = spec;
  if (start == null || end == null) return true;
  return start <= end
    ? monthOfYear >= start && monthOfYear <= end
    : monthOfYear >= start || monthOfYear <= end;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isDateKey(value: string): boolean {
  if (!DATE_KEY.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Weekday (0 Sunday) of a YYYY-MM-DD calendar day. */
export function dateKeyWeekday(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();
}

/** The plan's RecurrenceRule input, starting on a calendar day. */
export function planRecurrence(
  frequency: PlanCadence,
  startDateKey: string,
): AgreementRecurrenceInput {
  const dayOfWeek = dateKeyWeekday(startDateKey);
  if (frequency === "monthly") {
    return {
      frequency: "monthly",
      interval: 1,
      startDate: startDateKey,
      dayOfMonth: Number(startDateKey.slice(8, 10)),
    };
  }
  const interval =
    frequency === "weekly"
      ? 1
      : frequency === "every_2_weeks"
        ? 2
        : frequency === "every_3_weeks"
          ? 3
          : 4;
  return { frequency: "weekly", interval, startDate: startDateKey, dayOfWeek };
}

/**
 * The first visit's stored time. Calendar slots keep wall-clock digits in UTC
 * columns (src/lib/calendar/wall-clock.ts), so 9:00 on the day is 09:00Z, the
 * same default the plan builder uses (dateKeyToScheduledAt).
 */
export function planFirstVisitAt(startDateKey: string, startMin = 9 * 60): Date {
  const [y, m, d] = startDateKey.split("-").map(Number);
  return new Date(
    Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, Math.floor(startMin / 60), startMin % 60),
  );
}
