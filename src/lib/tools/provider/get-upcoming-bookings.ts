import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { formatDateForLanguage } from "@/lib/locale/format-locale";
import { requireCtx } from "@/lib/context";
import { formatBookingLocationLine } from "@/lib/delivery/booking-location";
import { getAssignedJobDaySchedule } from "@/lib/provider/crew-assigned-schedule";
import * as providerData from "@/lib/provider/provider-data";
import { formatBookingSlotLabel, getProviderTimezone } from "@/lib/scheduling/timezone";
import { buildUpcomingListCard } from "@/lib/tools/shared/list-cards";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import { shouldUseAssignedSchedule } from "@/lib/tools/provider/get-today-schedule";

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export const getUpcomingBookings = createTool({
  name: "get_upcoming_bookings",
  description:
    "Return upcoming bookings grouped by date. " +
    "Defaults to the next 7 days; can be set from 1 to 14. " +
    "Includes the calendar time (wall-clock plus zone tag), full address, and an Apple Maps URL (copy that URL so the address is tappable). " +
    "Call when someone in this thread asks what is on today / upcoming. " +
    "Crew results are jobs assigned to the sender. When the business owner asks in a crew group, return the full book.",
  parameters: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(14)
      .default(7)
      .describe("Number of calendar days ahead to include (1-14)"),
  }),
  handler: async ({ days }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const [language, timezone] = await Promise.all([
      loadProviderPreferredLanguage(ctx.tenantId, ctx.conversationId),
      getProviderTimezone(ctx.tenantId),
    ]);
    const now = new Date();
    const crewView = shouldUseAssignedSchedule(ctx.mode, ctx.role);
    const rows = crewView
      ? await getAssignedJobDaySchedule({
          tenantId: ctx.tenantId,
          actorId: ctx.actorId,
          // Job day slots are wall-clock values; compare against the
          // provider's local "now", not the server's UTC instant.
          from: instantToWallClock(now, timezone),
          to: new Date(instantToWallClock(now, timezone).getTime() + days * 24 * 60 * 60 * 1000),
          excludeCompletedBookings: true,
        })
      : await providerData.getUpcomingBookings(ctx.tenantId, now, days, timezone);

    if (rows.length === 0) {
      return `No upcoming bookings in the next ${days} day${days === 1 ? "" : "s"}.`;
    }

    const labelForDate = (d: Date) =>
      formatDateForLanguage(d, language, {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      });

    const formatHour = (d: Date) => formatBookingSlotLabel(d, timezone);

    // Group by calendar day.
    const groups: Map<string, { label: string; lines: string[] }> = new Map();
    for (const b of rows) {
      const d = new Date(b.scheduledAt);
      const key = labelForDate(d);
      if (!groups.has(key)) {
        groups.set(key, { label: key, lines: [] });
      }
      const customer = b.customerFirstName ?? "Customer";
      const addr = formatBookingLocationLine({
        addressLine1: b.addressLine1,
        city: b.city,
        state: b.state,
        zip: b.zip,
      });
      const statusNote =
        b.status !== "requested" && b.status !== "accepted"
          ? ` [${b.status}]`
          : "";
      const service = b.serviceCategoryName ? ` (${b.serviceCategoryName})` : "";
      groups.get(key)!.lines.push(
        `  ${formatHour(d)} - ${customer}${statusNote}${service} - ${addr}`,
      );
    }

    const output: string[] = [];
    for (const { label, lines } of groups.values()) {
      output.push(label);
      output.push(...lines);
    }
    // Owner answers get the list card; crew answers stay text.
    return toolResultWithUi(
      output.join("\n"),
      crewView ? null : buildUpcomingListCard(rows, days, instantToWallClock(now, timezone), language),
    );
  },
});

// Export isSameDay for testing.
export { isSameDay };
