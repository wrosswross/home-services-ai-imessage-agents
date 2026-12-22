import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";
import { formatMcpAddress, formatMcpCustomerName, formatMcpJobTime } from "@/records/lib/mcp/format";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { mapsRouteHref } from "@/records/lib/maps/route-link";
import { resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

/** Destination plus 9 waypoints, the most the Maps link carries (route-link.ts). */
export const MCP_ROUTE_MAX_STOPS = 10;

/**
 * Stops still to drive to. A quote-status booking is an in-person estimate
 * visit, so it is on the road too (the calendar's route button and the
 * texting agent's route already include it). Finished and cancelled rows
 * stay off.
 */
const ROUTE_STATUSES = ["quote", "requested", "accepted", "escrow_funded", "in_progress"] as const;

export const getRouteInputSchema = {
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Day to route, YYYY-MM-DD in the provider's local calendar. Defaults to today."),
};

/** Today's date (YYYY-MM-DD) on the provider's own calendar. */
function localToday(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * The day's remaining jobs and quote visits as one Google Maps link, in
 * schedule order, the same link the calendar's "route this day" button
 * builds. Visits have set times, so stops are never reordered.
 */
export async function getRoute(ctx: McpContext, args: { date?: string }) {
  const tz = resolveProviderTimeZone(ctx.timezone);
  const date = args.date ?? localToday(tz);
  // scheduledAt stores the provider's wall-clock digits as UTC, so the local
  // day is simply that date's 00:00 to the next day's 00:00 in UTC terms.
  const dayStart = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(dayStart.getTime())) return mcpError("Invalid date. Use YYYY-MM-DD.");
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  const rows = await prisma.booking.findMany({
    where: {
      providerProfileId: ctx.providerProfileId,
      scheduledAt: { gte: dayStart, lt: dayEnd },
      status: { in: [...ROUTE_STATUSES] },
    },
    orderBy: { scheduledAt: "asc" },
    take: 50,
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      customerName: true,
      addressLine1: true,
      city: true,
      state: true,
      zip: true,
      latitude: true,
      longitude: true,
      customerProfile: { select: { user: { select: { firstName: true, lastName: true } } } },
      conversation: { select: { lead: { select: { homeownerName: true } } } },
    },
  });

  const stops = rows.map((b) => ({
    jobId: b.id,
    ...formatMcpJobTime(b.scheduledAt, tz),
    customerName: formatMcpCustomerName({
      profileFirst: b.customerProfile?.user.firstName,
      profileLast: b.customerProfile?.user.lastName,
      customerName: b.customerName,
      leadName: b.conversation?.lead?.homeownerName,
    }),
    address: formatMcpAddress({
      addressLine1: b.addressLine1,
      city: b.city,
      state: b.state,
      zip: b.zip,
    }),
    quoteVisit: b.status === "quote",
    // Prisma Decimal; (0, 0) placeholders fall back to the address in route-link.
    latitude: Number(b.latitude),
    longitude: Number(b.longitude),
  }));

  const routed = stops.slice(0, MCP_ROUTE_MAX_STOPS);
  const url = mapsRouteHref(
    routed.map((s) => ({ latitude: s.latitude, longitude: s.longitude, address: s.address })),
  );
  const notInLink = stops
    .slice(MCP_ROUTE_MAX_STOPS)
    .map((s) => `${s.scheduledAtLocal} ${s.customerName}${s.quoteVisit ? " (quote visit)" : ""}`);
  const quoteVisits = routed.filter((s) => s.quoteVisit).length;

  return mcpSuccess({
    summary:
      stops.length === 0
        ? `No jobs left to drive to on ${date}.`
        : `${routed.length} stop${routed.length === 1 ? "" : "s"} on ${date}, in schedule order. Give the googleMapsUrl as a link; it starts from wherever they are.` +
          (quoteVisits > 0
            ? ` ${quoteVisits === 1 ? "1 stop is a quote visit" : `${quoteVisits} stops are quote visits`} (in-person estimate, quoteVisit: true); label ${quoteVisits === 1 ? "it" : "them"} "(quote visit)".`
            : "") +
          (notInLink.length > 0
            ? ` Google Maps takes ${MCP_ROUTE_MAX_STOPS} stops, so these are not in the link: ${notInLink.join(", ")}.`
            : ""),
    date,
    timezone: tz,
    googleMapsUrl: url,
    stops: routed.map(({ latitude: _lat, longitude: _lng, ...s }) => s),
    notInLink,
  });
}
