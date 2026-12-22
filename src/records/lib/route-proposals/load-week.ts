// Read one week of the calendar as route stops.

import type { BookingStatus } from "@/records/db/client";

import { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

import { toLatLng, type LatLng } from "./geo";
import type { RouteStop } from "./pack-week";
import { addDays, dateKey, faceOfDate, parseQuietStart } from "./week-window";

/** Jobs that are on the calendar and still to be driven to. */
export const ROUTE_STOP_STATUSES: BookingStatus[] = ["accepted", "escrow_funded", "in_progress"];

export type WeekStop = RouteStop & {
  scheduledAt: Date;
  serviceAgreementId: string | null;
  customerName: string;
};

export type RouteContext = {
  timeZone: string;
  base: LatLng | null;
  /** When the owner's quiet hours start, minutes after midnight (comms preference). */
  quietStartMin: number;
};

export type RouteWeek = RouteContext & { stops: WeekStop[] };

/** The owner's quiet hours start, read from the messaging side; its default when missing. */
export async function loadQuietStartMin(providerProfileId: string): Promise<number> {
  try {
    const rows = await prisma.$queryRaw<Array<{ quiet_hours_start: string | null }>>(Prisma.sql`
      SELECT quiet_hours_start
      FROM comms.provider_preferences
      WHERE tenant_id = ${providerProfileId}::uuid
      LIMIT 1
    `);
    return parseQuietStart(rows[0]?.quiet_hours_start);
  } catch {
    return parseQuietStart(null);
  }
}

export async function loadProviderRouteContext(
  providerProfileId: string,
): Promise<RouteContext | null> {
  const provider = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      timezone: true,
      latitude: true,
      longitude: true,
      mapHomeLatitude: true,
      mapHomeLongitude: true,
    },
  });
  if (!provider) return null;
  return {
    quietStartMin: await loadQuietStartMin(providerProfileId),
    timeZone: resolveProviderTimeZone(provider.timezone),
    base:
      toLatLng(provider.mapHomeLatitude, provider.mapHomeLongitude) ??
      toLatLng(provider.latitude, provider.longitude),
  };
}

/** Every job in the week starting `weekStart` (a Monday, YYYY-MM-DD). */
export async function loadRouteWeek(
  providerProfileId: string,
  weekStart: string,
): Promise<RouteWeek | null> {
  const ctx = await loadProviderRouteContext(providerProfileId);
  if (!ctx) return null;
  const bookings = await prisma.booking.findMany({
    where: {
      providerProfileId,
      status: { in: ROUTE_STOP_STATUSES },
      scheduledAt: { gte: faceOfDate(weekStart), lt: faceOfDate(addDays(weekStart, 7)) },
    },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      rescheduleStatus: true,
      // A visit a past week's route already moved (not its plan's later
      // visits, which the route may pack again).
      routeProposalVisits: { where: { appliedAt: { not: null } }, select: { id: true }, take: 1 },
      estimatedDurationMin: true,
      latitude: true,
      longitude: true,
      city: true,
      customerName: true,
      serviceAgreementId: true,
      customer: { select: { name: true } },
      serviceAgreement: {
        select: { status: true, routeFixedWeekday: true, customer: { select: { name: true } } },
      },
      jobDays: { select: { timeLock: true } },
    },
    orderBy: { scheduledAt: "asc" },
  });

  // A plan with two visits this week keeps both where they are: moving one
  // could land it on the other's day.
  const visitsPerPlan = new Map<string, number>();
  for (const b of bookings) {
    if (b.serviceAgreementId) {
      visitsPerPlan.set(b.serviceAgreementId, (visitsPerPlan.get(b.serviceAgreementId) ?? 0) + 1);
    }
  }

  const stops: WeekStop[] = bookings.map((b) => {
    const point = toLatLng(b.latitude, b.longitude);
    const movable =
      b.status === "accepted" &&
      // This visit was moved by an accepted week already: never moved again.
      b.routeProposalVisits.length === 0 &&
      b.rescheduleStatus !== "pending" &&
      (b.serviceAgreementId ? visitsPerPlan.get(b.serviceAgreementId) === 1 : false) &&
      b.serviceAgreement?.status === "active" &&
      b.serviceAgreement.routeFixedWeekday == null &&
      b.jobDays.length <= 1 &&
      b.jobDays.every((d) => d.timeLock === "flexible") &&
      point !== null;
    return {
      id: b.id,
      date: dateKey(b.scheduledAt),
      startMin: b.scheduledAt.getUTCHours() * 60 + b.scheduledAt.getUTCMinutes(),
      durationMin: b.estimatedDurationMin ?? 0,
      point,
      city: b.city,
      movable,
      scheduledAt: b.scheduledAt,
      serviceAgreementId: b.serviceAgreementId,
      customerName:
        b.serviceAgreement?.customer.name?.trim() ||
        b.customer?.name?.trim() ||
        b.customerName?.trim() ||
        "Customer",
    };
  });

  return { ...ctx, stops };
}
