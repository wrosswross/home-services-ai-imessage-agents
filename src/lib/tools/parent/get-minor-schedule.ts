import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatBookingLocationLine } from "@/lib/delivery/booking-location";
import * as parentData from "@/lib/parent/parent-data";
import {
  formatBookingSlotLabel,
  getProviderTimezone,
} from "@/lib/scheduling/timezone";

export const getMinorSchedule = createTool({
  name: "get_minor_schedule",
  description:
    "Get the upcoming job schedule for the linked minor provider. " +
    "Shows the next several jobs: date, time, service type, and full address plus an Apple Maps URL.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const id = ctx.scopedToProviderProfileId;
    if (!id) return "No linked provider found.";

    const bookings = await parentData.getMinorUpcomingBookings(id, 5);
    if (bookings.length === 0) return "No upcoming jobs scheduled.";

    // scopedToProviderProfileId is the minor's provider profile (= tenant).
    const timezone = await getProviderTimezone(id);

    return bookings
      .map((b) => {
        const when = new Intl.DateTimeFormat("en-US", {
          timeZone: "UTC",
          weekday: "short",
          month: "short",
          day: "numeric",
        }).format(b.scheduledAt);
        const time = formatBookingSlotLabel(b.scheduledAt, timezone);
        const addr = formatBookingLocationLine({
          addressLine1: b.addressLine1,
          city: b.city,
          state: b.state,
          zip: b.zip,
        });
        const place = addr || [b.city, b.state].filter(Boolean).join(", ");
        return `${when} at ${time} - ${b.serviceCategoryName ?? "service"} - ${place}`;
      })
      .join("\n");
  },
});
