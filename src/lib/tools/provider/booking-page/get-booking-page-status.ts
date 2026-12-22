import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  fetchBookingPageStatus,
  isVillageCallError,
  type BookingPageItem,
} from "@/lib/village/booking-page-client";

import { bookingPageAccessError } from "./run-page-change";
import { villageErrorText } from "./village-error-text";

/** How Vinny fixes each item over text. */
const HOW_TO: Record<BookingPageItem, string> = {
  logo: "ask them to text their logo as a photo, then set_logo",
  services: "get names and prices, then update_services",
  area: "ask where they work, then update_service_area",
  hours: "ask which days and hours they take jobs, then update_availability",
  headline: "offer a short line in their voice, then update_page_text",
  description: "offer a few sentences in their voice, then update_page_text",
};

export const getBookingPageStatus = createTool({
  name: "get_booking_page_status",
  description:
    "What's set and what's missing on the provider's public booking page: logo, services with prices, " +
    "service area, hours, headline, and description. Call when they ask what's missing, want to finish " +
    "setting up their page, or before walking them through setup one item at a time.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = bookingPageAccessError(ctx);
    if (denied) return denied;

    const status = await fetchBookingPageStatus(ctx.tenantId);
    if (isVillageCallError(status)) {
      return `${villageErrorText("check the booking page", status, "changed")} Do not guess what is missing.`;
    }

    const lines = status.items.map(
      (i) => `- ${i.label}: ${i.done ? "done" : "missing"} (${i.detail})`,
    );
    const next = status.items
      .filter((i) => !i.done)
      .map((i) => `- ${i.label}: ${HOW_TO[i.item]}`);
    return [
      `Booking page: ${status.bookingPageUrl ?? "no address yet"}${status.published ? "" : " (not published yet)"}`,
      ...lines,
      "",
      next.length > 0
        ? "To finish, go one item at a time:\n" + next.join("\n")
        : "Everything on the booking page is set.",
    ].join("\n");
  },
});
