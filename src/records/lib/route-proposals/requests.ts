// A customer who was moved asks for another day. The messaging side
// calls this through its signed route after Vinny reads the reply.
//
// A request that fits the route (the day is already worked and it adds no
// more than FIT_EXTRA_MIN of driving) is done on the spot. One that doesn't
// fit goes to the owner in Needs You ("Kim Vo asked for Thursdays"), who
// either allows the day or keeps the customer on their street's day.
// Allowing pins the plan to that weekday so later weeks never move it back.

import { emitBookingDaysChanged } from "@/records/lib/comms/booking-event-payload";
import { prisma } from "@/records/lib/prisma";

import { loadRouteWeek } from "./load-week";
import { movePlanVisitsFrom } from "./move-visits";
import { extraMinutesForMove } from "./pack-week";
import { addDays, dateKey, faceOfDate, mondayIndex, tomorrowKey, weekdayOf } from "./week-window";

/** Up to this many extra minutes of driving, a requested day just happens. */
export const FIT_EXTRA_MIN = 5;

export type RouteRequestFacts = {
  visitId: string;
  customerName: string;
  requestedWeekday: number;
  /** The day the route has them on now. */
  currentWeekday: number;
  extraMinutes: number | null;
};

export type RecordRequestResult =
  | ({ ok: true; status: "fit" | "open" | "unchanged" } & RouteRequestFacts)
  | { ok: false; reason: "not_found" | "already_decided" };

export type SettleRequestResult =
  | ({ ok: true; decision: "allow" | "keep"; alreadyDecided: boolean } & RouteRequestFacts)
  | { ok: false; reason: "not_found" | "not_open" };

const weekStartOf = (key: string) => addDays(key, -mondayIndex(weekdayOf(key)));

/** The date with `weekday` in the same Monday-to-Sunday week as `key`. */
export function sameWeekDate(key: string, weekday: number): string {
  return addDays(weekStartOf(key), mondayIndex(weekday));
}

async function loadVisit(providerProfileId: string, visitId: string) {
  return prisma.routeProposalVisit.findFirst({
    where: { id: visitId, providerProfileId, appliedAt: { not: null } },
    select: {
      id: true,
      bookingId: true,
      serviceAgreementId: true,
      requestedWeekday: true,
      requestStatus: true,
      requestExtraMin: true,
      booking: { select: { scheduledAt: true } },
      serviceAgreement: { select: { customer: { select: { name: true } } } },
    },
  });
}

type LoadedVisit = NonNullable<Awaited<ReturnType<typeof loadVisit>>>;

const facts = (
  visit: LoadedVisit,
  requestedWeekday: number,
  extraMinutes: number | null,
): RouteRequestFacts => ({
  visitId: visit.id,
  customerName: visit.serviceAgreement.customer.name?.trim() || "Customer",
  requestedWeekday,
  currentWeekday: visit.booking.scheduledAt.getUTCDay(),
  extraMinutes,
});

/** Move the plan to `weekday` from this visit on, and pin it there. */
async function moveToWeekday(
  providerProfileId: string,
  visit: LoadedVisit,
  weekday: number,
  minDate: string,
  /** The owner decided it (in Needs You or chat), so don't text them about it. */
  byOwner = false,
): Promise<void> {
  const current = visit.booking.scheduledAt;
  const target = sameWeekDate(dateKey(current), weekday);
  const firstTo = faceOfDate(target, current.getUTCHours() * 60 + current.getUTCMinutes());
  const moved = await prisma.$transaction(async (tx) => {
    const result = await movePlanVisitsFrom(tx, {
      providerProfileId,
      serviceAgreementId: visit.serviceAgreementId,
      bookingId: visit.bookingId,
      firstTo,
      minDate,
    });
    await tx.serviceAgreement.update({
      where: { id: visit.serviceAgreementId },
      data: { routeFixedWeekday: weekday },
    });
    return result.moved;
  });
  // This week's visit, like a calendar edit (invite, crew, schedule_change).
  const first = moved.find((m) => m.bookingId === visit.bookingId);
  if (first) {
    await emitBookingDaysChanged(first.bookingId, providerProfileId, first.from, {
      skipProviderNotice: byOwner,
    });
  }
}

export async function recordRouteRequest(input: {
  providerProfileId: string;
  visitId: string;
  requestedWeekday: number;
  timeZone: string;
  now?: Date;
}): Promise<RecordRequestResult> {
  const now = input.now ?? new Date();
  const visit = await loadVisit(input.providerProfileId, input.visitId);
  if (!visit) return { ok: false, reason: "not_found" };
  if (visit.requestStatus === "allowed" || visit.requestStatus === "kept") {
    return { ok: false, reason: "already_decided" };
  }
  const currentKey = dateKey(visit.booking.scheduledAt);
  if (weekdayOf(currentKey) === input.requestedWeekday) {
    return { ok: true, status: "unchanged", ...facts(visit, input.requestedWeekday, 0) };
  }
  if (visit.requestStatus === "open" && visit.requestedWeekday === input.requestedWeekday) {
    return {
      ok: true,
      status: "open",
      ...facts(visit, input.requestedWeekday, visit.requestExtraMin),
    };
  }

  const target = sameWeekDate(currentKey, input.requestedWeekday);
  const week = await loadRouteWeek(input.providerProfileId, weekStartOf(currentKey));
  const workedDay = week?.stops.some((s) => s.date === target && s.id !== visit.bookingId) ?? false;
  const extra = week ? extraMinutesForMove(week.stops, visit.bookingId, target, week.base) : null;
  const minDate = tomorrowKey(now, input.timeZone);
  const fits = workedDay && extra !== null && extra <= FIT_EXTRA_MIN && target >= minDate;

  if (fits) {
    await moveToWeekday(input.providerProfileId, visit, input.requestedWeekday, minDate);
  }
  await prisma.routeProposalVisit.update({
    where: { id: visit.id },
    data: {
      requestedWeekday: input.requestedWeekday,
      requestStatus: fits ? "fit" : "open",
      requestedAt: now,
      requestExtraMin: extra,
    },
  });
  return {
    ok: true,
    status: fits ? "fit" : "open",
    ...facts(visit, input.requestedWeekday, extra),
  };
}

export async function settleRouteRequest(input: {
  providerProfileId: string;
  visitId: string;
  decision: "allow" | "keep";
  timeZone: string;
  now?: Date;
}): Promise<SettleRequestResult> {
  const now = input.now ?? new Date();
  const visit = await loadVisit(input.providerProfileId, input.visitId);
  if (!visit || visit.requestedWeekday == null) return { ok: false, reason: "not_found" };
  const requested = visit.requestedWeekday;
  const done = input.decision === "allow" ? "allowed" : "kept";
  if (visit.requestStatus === done) {
    return {
      ok: true,
      decision: input.decision,
      alreadyDecided: true,
      ...facts(visit, requested, visit.requestExtraMin),
    };
  }
  if (visit.requestStatus !== "open") return { ok: false, reason: "not_open" };

  const before = facts(visit, requested, visit.requestExtraMin);
  if (input.decision === "allow") {
    await moveToWeekday(
      input.providerProfileId,
      visit,
      requested,
      tomorrowKey(now, input.timeZone),
      true,
    );
  }
  await prisma.routeProposalVisit.update({
    where: { id: visit.id },
    data: { requestStatus: done },
  });
  return { ok: true, decision: input.decision, alreadyDecided: false, ...before };
}
