import { Prisma } from "@/records/db/client";
import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import { inngest } from "@/records/inngest/client";
import { prisma } from "@/records/lib/prisma";
import { createInitialJobDay } from "@/records/lib/jobs/job-days";
import { shiftScheduledAtByDays } from "@/records/lib/service-agreements/bulk-shift";
import {
  initialRenewedThroughSeason,
  isDateCoveredByPlan,
  isSeasonal,
} from "@/records/lib/service-agreements/season-coverage";
import {
  priceInEffectOn,
  type PriceHistoryRow,
} from "@/records/lib/service-agreements/renewals/price-history";
import {
  addZonedDays,
  addZonedMonths,
  resolveProviderTimeZone,
} from "@/records/lib/service-agreements/timezone";

const WINDOW_DAYS = 40;

/** Coerce Prisma Decimal / number / string coords for Booking create. */
function toCoord(value: unknown): Prisma.Decimal {
  if (value instanceof Prisma.Decimal) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Prisma.Decimal(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    return new Prisma.Decimal(value);
  }
  if (
    value != null &&
    typeof value === "object" &&
    "toString" in value &&
    typeof (value as { toString: () => string }).toString === "function"
  ) {
    return new Prisma.Decimal(String(value));
  }
  return new Prisma.Decimal(0);
}

/**
 * Advance one recurrence step from `from`.
 *
 * Calendar arithmetic uses `timeZone` (provider IANA tz when available) so
 * weekly/monthly steps land on the intended local calendar day. Wall-clock
 * time-of-day from the anchor: as observed in that timezone; is preserved
 * across steps; the Instant is stored as UTC Timestamptz.
 *
 * - `weekly` + interval N → +7N local days
 * - `biweekly` → legacy alias for weekly × 2 (interval still multiplies)
 * - otherwise → monthly (+N months)
 *
 * When `timeZone` is `"UTC"`, this matches historical UTC `setUTCDate` /
 * `setUTCMonth` behavior (UTC wall-clock on the stored Instant).
 */
export function nextOccurrence(
  from: Date,
  frequency: string,
  interval: number,
  timeZone: string = "UTC",
): Date {
  const step = Math.max(1, interval);
  const freq = frequency.toLowerCase();
  if (freq === "weekly") {
    return addZonedDays(from, 7 * step, timeZone);
  }
  if (freq === "biweekly") {
    // Legacy alias: biweekly ≡ weekly with effective interval 2×.
    return addZonedDays(from, 14 * step, timeZone);
  }
  return addZonedMonths(from, step, timeZone);
}

export function occurrencesInWindow(
  anchor: Date,
  frequency: string,
  interval: number,
  now: Date,
  windowEnd: Date,
  endDate: Date | null,
  timeZone: string = "UTC",
  season?: {
    startMonth: number | null;
    endMonth: number | null;
    /**
     * Last season the customer agreed to (see season-coverage.ts). Required so
     * a seasonal caller can't forget it: a seasonal plan never runs into a
     * season after this one until a renewal moves it forward.
     */
    renewedThroughSeason: number | null;
  } | null,
): Date[] {
  const out: Date[] = [];
  let cursor = new Date(anchor);
  for (let i = 0; i < 500; i++) {
    if (cursor.getTime() > windowEnd.getTime()) break;
    if (endDate && cursor.getTime() > endDate.getTime()) break;
    if (cursor.getTime() > now.getTime()) {
      const covered =
        !season ||
        isDateCoveredByPlan({
          season,
          renewedThroughSeason: season.renewedThroughSeason,
          date: cursor,
          timeZone,
        });
      if (covered) out.push(new Date(cursor));
    }
    cursor = nextOccurrence(cursor, frequency, interval, timeZone);
  }
  return out;
}

type AnchorBooking = {
  id: string;
  scheduledAt: Date;
  routeSlotAt?: Date | null;
  status: string;
  providerProfileId: string;
  serviceOfferingId: string;
  providerServiceId: string | null;
  estimatedDurationMin: number | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
  latitude: unknown;
  longitude: unknown;
  customerNotes: string | null;
  quotedAmountCents: number | null;
  totalChargedCents: number | null;
  conversationId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
};

type AgreementSnapshot = {
  id: string;
  status: string;
  seasonStartMonth: number | null;
  seasonEndMonth: number | null;
  renewedThroughSeason: number | null;
  routeDayOffset?: number | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: unknown;
  longitude: unknown;
  recurringPriceCents: number;
  /** Price history (renewals, owner edits): each visit is priced on its date. */
  prices?: PriceHistoryRow[];
  durationMin: number | null;
  providerServiceId: string | null;
  conversationId: string | null;
};

function cloneBookingData(
  anchor: AnchorBooking,
  when: Date,
  ruleId: string,
  agreement: AgreementSnapshot | null,
  priceOn: Date = when,
) {
  const useAgreementAddress = Boolean(agreement?.addressLine1);
  return {
    providerProfileId: anchor.providerProfileId,
    serviceOfferingId: anchor.serviceOfferingId,
    providerServiceId: agreement?.providerServiceId ?? anchor.providerServiceId,
    estimatedDurationMin: agreement?.durationMin ?? anchor.estimatedDurationMin,
    addressLine1: useAgreementAddress ? (agreement!.addressLine1 as string) : anchor.addressLine1,
    addressLine2: useAgreementAddress ? (agreement!.addressLine2 ?? null) : anchor.addressLine2,
    city: useAgreementAddress ? (agreement!.city ?? anchor.city) : anchor.city,
    state: useAgreementAddress ? (agreement!.state ?? anchor.state) : anchor.state,
    zip: useAgreementAddress ? (agreement!.zip ?? anchor.zip) : anchor.zip,
    latitude: toCoord(agreement?.latitude != null ? agreement.latitude : anchor.latitude),
    longitude: toCoord(agreement?.longitude != null ? agreement.longitude : anchor.longitude),
    customerNotes: anchor.customerNotes,
    customerName: anchor.customerName,
    customerPhone: anchor.customerPhone,
    customerEmail: anchor.customerEmail,
    status: "accepted" as const,
    quotedAmountCents:
      agreement != null ? priceInEffectOn(priceOn, agreement) : anchor.quotedAmountCents,
    totalChargedCents: anchor.totalChargedCents,
    recurrenceRuleId: ruleId,
    conversationId: agreement?.conversationId ?? anchor.conversationId,
    serviceAgreementId: agreement?.id ?? null,
    scheduledAt: when,
  };
}

/**
 * Where a new visit goes once the weekly route has moved its plan: its slot
 * plus the plan's day offset. Whether the visit belongs to the plan (end
 * date, season, the last season the customer agreed to) is decided on the
 * slot, as occurrencesInWindow already did, never on the moved day: the
 * visits the route moved on the calendar follow the same rule
 * (src/lib/route-proposals/move-visits.ts), so a plan's last paid visit is
 * kept whether or not it was inside the 40-day window when the plan moved.
 */
export function routeShiftedVisitAt(slot: Date, offsetDays: number): Date {
  return offsetDays === 0 ? slot : shiftScheduledAtByDays(slot, offsetDays);
}

export async function generateRecurringBookings(
  now: Date = new Date(),
  options?: { ruleId?: string },
): Promise<{ rulesProcessed: number; bookingsCreated: number }> {
  const windowEnd = new Date(now.getTime() + WINDOW_DAYS * 24 * 60 * 60_000);

  // Active agreement rules + legacy bare rules (no ServiceAgreement).
  const rules = await prisma.recurrenceRule.findMany({
    where: {
      AND: [
        ...(options?.ruleId ? [{ id: options.ruleId }] : []),
        { OR: [{ endDate: null }, { endDate: { gte: now } }] },
        {
          OR: [{ serviceAgreement: null }, { serviceAgreement: { status: "active" } }],
        },
      ],
    },
    select: {
      id: true,
      frequency: true,
      interval: true,
      endDate: true,
      providerProfile: { select: { timezone: true } },
      serviceAgreement: {
        select: {
          id: true,
          status: true,
          seasonStartMonth: true,
          seasonEndMonth: true,
          renewedThroughSeason: true,
          routeDayOffset: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          state: true,
          zip: true,
          latitude: true,
          longitude: true,
          recurringPriceCents: true,
          prices: { select: { priceCents: true, effectiveFrom: true } },
          durationMin: true,
          providerServiceId: true,
          conversationId: true,
        },
      },
      bookings: {
        orderBy: { scheduledAt: "asc" },
        select: {
          id: true,
          scheduledAt: true,
          routeSlotAt: true,
          status: true,
          source: true,
          importBatchId: true,
          providerProfileId: true,
          serviceOfferingId: true,
          providerServiceId: true,
          estimatedDurationMin: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          state: true,
          zip: true,
          latitude: true,
          longitude: true,
          customerNotes: true,
          quotedAmountCents: true,
          totalChargedCents: true,
          conversationId: true,
          customerName: true,
          customerPhone: true,
          customerEmail: true,
        },
      },
    },
  });

  let bookingsCreated = 0;
  for (const rule of rules) {
    const anchorBooking = rule.bookings[0] as AnchorBooking | undefined;
    if (!anchorBooking) continue;

    const agreement = rule.serviceAgreement as AgreementSnapshot | null;
    // Imports always pair a rule with a draft agreement (drafts are filtered
    // above). A bare rule anchored on imported history is rejected so an
    // import can never start real visits on its own.
    if (!agreement && rule.bookings.some((b) => isImportedRecord(b))) continue;
    const timeZone = resolveProviderTimeZone(rule.providerProfile.timezone);
    const season = agreement
      ? { startMonth: agreement.seasonStartMonth, endMonth: agreement.seasonEndMonth }
      : null;
    // Every seasonal plan gets a marker at creation or in the backfill. Should
    // one still be missing, fall back to the first visit's season, never to
    // "now", so a missing value can't roll the plan into a new season.
    const renewedThroughSeason =
      agreement && isSeasonal(season)
        ? (agreement.renewedThroughSeason ??
          initialRenewedThroughSeason(season, anchorBooking.scheduledAt, timeZone))
        : null;

    const occurrences = occurrencesInWindow(
      // A route-moved first visit still steps from the slot it was made for,
      // or its move would be applied twice (once here, once from the offset).
      anchorBooking.routeSlotAt ?? anchorBooking.scheduledAt,
      rule.frequency,
      rule.interval,
      now,
      windowEnd,
      rule.endDate,
      timeZone,
      season ? { ...season, renewedThroughSeason } : null,
    );

    // A renewal's new price has started: the plan's own price follows it, so
    // screens and invoices that read recurringPriceCents show today's price.
    if (agreement && (agreement.prices?.length ?? 0) > 0) {
      const today = priceInEffectOn(now, agreement);
      if (today !== agreement.recurringPriceCents) {
        await prisma.serviceAgreement.update({
          where: { id: agreement.id },
          data: { recurringPriceCents: today },
        });
        agreement.recurringPriceCents = today;
      }
    }

    const live = rule.bookings.filter((b) => b.status !== "cancelled");
    // A visit the weekly route moved still holds the slot it was made for.
    const existing = new Set(
      live.flatMap((b) => [
        b.scheduledAt.getTime(),
        ...(b.routeSlotAt ? [b.routeSlotAt.getTime()] : []),
      ]),
    );
    // Set by a weekly route move (src/lib/route-proposals/move-visits.ts).
    // A one-week hand move never carries; only the plan's own offset does.
    const routeShiftDays = agreement?.routeDayOffset ?? 0;

    for (const when of occurrences) {
      if (existing.has(when.getTime())) continue;
      const at = routeShiftedVisitAt(when, routeShiftDays);
      // A moved plan's shifted day can meet a visit already on the calendar
      // (a hand move, an older offset): never make a second one there.
      if (routeShiftDays !== 0 && existing.has(at.getTime())) continue;
      await prisma.$transaction(async (tx) => {
        const created = await tx.booking.create({
          data: {
            // Priced on its slot: the visit belongs to the slot's season.
            ...cloneBookingData(anchorBooking, at, rule.id, agreement, when),
            ...(routeShiftDays === 0 ? {} : { routeSlotAt: when }),
          },
          select: { id: true, estimatedDurationMin: true },
        });
        const anchorDay = await tx.jobDay.findFirst({
          where: { bookingId: anchorBooking.id },
          orderBy: { startsAt: "asc" },
          select: { timeLock: true },
        });
        await createInitialJobDay(tx, {
          bookingId: created.id,
          providerProfileId: anchorBooking.providerProfileId,
          startsAt: at,
          estimatedDurationMin: created.estimatedDurationMin,
          timeLock: anchorDay?.timeLock ?? "flexible",
        });
      });
      existing.add(when.getTime());
      if (routeShiftDays !== 0) existing.add(at.getTime());
      bookingsCreated++;
    }
  }

  return { rulesProcessed: rules.length, bookingsCreated };
}

export const recurrenceGenerator = inngest.createFunction(
  { id: "recurrence-generator", name: "Recurring booking generator" },
  { cron: "0 6 * * *" },
  async ({ step }) => {
    return step.run("generate", () => generateRecurringBookings());
  },
);
