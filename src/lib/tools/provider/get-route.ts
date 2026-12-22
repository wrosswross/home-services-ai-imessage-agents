import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatBookingAddress } from "@/lib/delivery/booking-location";
import { buildGoogleMapsDirectionsUrl } from "@/lib/prospect/route-optimizer";
import * as providerData from "@/lib/provider/provider-data";
import { getAssignedJobDaySchedule } from "@/lib/provider/crew-assigned-schedule";
import {
  resolveRouteDay,
  ROUTE_MAX_DAYS_AHEAD,
  ROUTE_MAX_DAYS_BACK,
  type RouteDayWhen,
} from "@/lib/scheduling/resolve-route-day";
import {
  formatBookingSlotLabel,
  getProviderTimezone,
} from "@/lib/scheduling/timezone";

import { shouldUseAssignedSchedule } from "./get-today-schedule";

/**
 * The Google Maps app takes a destination plus up to 8 waypoints when the
 * origin is left out (it starts from wherever they are). Past that the link
 * silently drops stops, so we cap and say so.
 */
export const MAX_ROUTE_STOPS = 9;

/** Jobs that are finished, so they don't belong on today's road. */
const DONE_STATUSES = new Set([
  "completed",
  "confirmed",
  "paid_out",
  "disputed",
  "cancelled",
]);

export type RouteStop = { time: string; name: string; address: string };

/**
 * Which of a day's jobs go on the route. Only today drops jobs already done
 * (they are behind you). Another day routes everything that was scheduled:
 * a future day has nothing finished yet worth hiding, and a past day is asked
 * about to see what was on the road.
 */
export function isRoutableStatus(status: string, when: RouteDayWhen): boolean {
  if (status === "cancelled") return false;
  return when !== "today" || !DONE_STATUSES.has(status);
}

/**
 * The day's jobs as one route, in schedule order. Appointments have set
 * times, so unlike the prospect planner this never reorders stops.
 */
export function buildDayRoute(
  rows: providerData.BookingRow[],
  timezone: string,
  when: RouteDayWhen = "today",
): {
  stops: RouteStop[];
  missingAddress: RouteStop[];
  overflow: RouteStop[];
  url: string | null;
} {
  const stops: RouteStop[] = [];
  const missingAddress: RouteStop[] = [];
  const ordered = [...rows]
    .filter((b) => isRoutableStatus(b.status, when))
    .sort(
      (a, b) =>
        new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime(),
    );
  for (const b of ordered) {
    const stop: RouteStop = {
      time: formatBookingSlotLabel(new Date(b.scheduledAt), timezone),
      name: b.customerFirstName ?? "Customer",
      address: formatBookingAddress({
        addressLine1: b.addressLine1,
        city: b.city,
        state: b.state,
        zip: b.zip,
      }),
    };
    // A street with no city or state won't route reliably; ask instead.
    if (!stop.address || !b.addressLine1?.trim()) missingAddress.push(stop);
    else stops.push(stop);
  }
  const routed = stops.slice(0, MAX_ROUTE_STOPS);
  return {
    stops: routed,
    missingAddress,
    overflow: stops.slice(MAX_ROUTE_STOPS),
    url: routed.length > 0 ? buildGoogleMapsDirectionsUrl(routed) : null,
  };
}

export function formatDayRoute(
  label: string,
  route: ReturnType<typeof buildDayRoute>,
  when: RouteDayWhen = "today",
): string {
  if (!route.url) {
    if (route.missingAddress.length > 0) {
      const names = route.missingAddress
        .map((s) => `${s.time} ${s.name}`)
        .join(", ");
      const which = when === "today" ? "jobs left" : "jobs";
      return `No route for ${label}: none of the ${which} have an address (${names}).`;
    }
    return when === "today"
      ? `No jobs left to drive to ${label}.`
      : `No jobs scheduled for ${label}.`;
  }
  const lines = route.stops.map(
    (s, i) => `${i + 1}. ${s.time} ${s.name}, ${s.address}`,
  );
  const out = [
    `Route for ${label}, ${route.stops.length} stop${route.stops.length === 1 ? "" : "s"} in schedule order:`,
    ...lines,
    `Google Maps (starts from where you are): ${route.url}`,
  ];
  if (when === "past") {
    out.push("That day is past, so this is what was scheduled, finished jobs included.");
  }
  if (route.overflow.length > 0) {
    out.push(
      `Google Maps only takes ${MAX_ROUTE_STOPS} stops, so these are not in the link: ` +
        route.overflow.map((s) => `${s.time} ${s.name}`).join(", "),
    );
  }
  if (route.missingAddress.length > 0) {
    out.push(
      "No address on file, so not in the route: " +
        route.missingAddress.map((s) => `${s.time} ${s.name}`).join(", "),
    );
  }
  return out.join("\n");
}

export const getRoute = createTool({
  name: "get_route",
  description:
    "One Google Maps link that drives one day's jobs in schedule order, starting from where they " +
    "are, plus the stop list. Works for any single day: today (default), tomorrow, a weekday, or a " +
    `date, from ${ROUTE_MAX_DAYS_BACK} days back to ${ROUTE_MAX_DAYS_AHEAD} days ahead. Call when ` +
    "they ask for their route, directions for a day, or to map their jobs (\"route for Monday\", " +
    "\"map Oct 26\"). Never say the route only covers today or tomorrow. Pass date as YYYY-MM-DD on " +
    "the provider's calendar when you know it; otherwise pass day as today, tomorrow, or a weekday " +
    "like monday or next monday and the tool resolves it in the provider's time zone. Today leaves " +
    "out jobs already marked done; any other day includes every scheduled job. The result names " +
    "the day it routed, so repeat that date back. Put the Google Maps URL on its own line so it is " +
    "tappable. Crew get only the jobs assigned to them; the owner gets the whole book.",
  parameters: z.object({
    day: z
      .string()
      .optional()
      .describe(
        'today (default), tomorrow, or a weekday such as "monday" or "next monday". Ignored when date is set.',
      ),
    date: z
      .string()
      .optional()
      .describe("A specific day as YYYY-MM-DD on the provider's calendar. Wins over day."),
  }),
  handler: async ({ day, date }): Promise<string> => {
    const ctx = requireCtx();
    const timezone = await getProviderTimezone(ctx.tenantId);
    const resolved = resolveRouteDay({ day, date }, new Date(), timezone);
    if (!resolved.ok) return resolved.message;
    const { dayStart: from, dayEnd: to, label, when } = resolved.day;
    const rows = shouldUseAssignedSchedule(ctx.mode, ctx.role)
      ? await getAssignedJobDaySchedule({
          tenantId: ctx.tenantId,
          actorId: ctx.actorId,
          from,
          to,
        })
      : await providerData.getBookingsOnDay(ctx.tenantId, from, to);
    return formatDayRoute(label, buildDayRoute(rows, timezone, when), when);
  },
});
