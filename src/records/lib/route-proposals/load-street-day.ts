// "The day we're on your street" for an address: the weekday of the business's
// plan visits nearest it over the next four weeks. The sign-up steps offer this
// day; the route uses the same rule.
// Not yet called from the sign-up step. Keep one street-day rule:
// streetWeekday() in street-day.ts, which the weekly route's packer already
// uses (proposal.ts); don't add a second.

import { prisma } from "@/records/lib/prisma";

import { toLatLng, type LatLng } from "./geo";
import { ROUTE_STOP_STATUSES } from "./load-week";
import { streetWeekday, type DatedPoint } from "./street-day";

const LOOKAHEAD_DAYS = 28;

export async function loadStreetWeekday(
  providerProfileId: string,
  point: LatLng,
  now: Date = new Date(),
): Promise<number | null> {
  const visits = await prisma.booking.findMany({
    where: {
      providerProfileId,
      serviceAgreementId: { not: null },
      status: { in: ROUTE_STOP_STATUSES },
      scheduledAt: { gte: now, lt: new Date(now.getTime() + LOOKAHEAD_DAYS * 24 * 60 * 60_000) },
    },
    select: { scheduledAt: true, latitude: true, longitude: true },
    take: 500,
  });
  const dated: DatedPoint[] = [];
  for (const v of visits) {
    const p = toLatLng(v.latitude, v.longitude);
    if (p) dated.push({ point: p, weekday: v.scheduledAt.getUTCDay() });
  }
  return streetWeekday(point, dated);
}
