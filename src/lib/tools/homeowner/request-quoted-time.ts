// The customer answered their instant quote text with the time they want.
// This is the text side of the lead's one booking path: it goes through the
// same one-hold ledger as a time picked in the quiz (place-hold.ts), so a
// customer who picks online AND replies by text never ends up with two holds
// or two calendar entries. A different time after a hold exists becomes a
// change request for the provider.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  describeMoveForAgent,
  moveDirectChatToGroup,
} from "@/lib/delivery/move-direct-chat-to-group";
import { findLatestInstantQuoteLead } from "@/lib/instant-quote/hold-ledger";
import { placeInstantQuoteHold } from "@/lib/instant-quote/place-hold";
import { findRecordedTimePick, formatTimePickLabel } from "@/lib/instant-quote/time-pick";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import { validateStartIso } from "@/lib/scheduling/resolve-relative-date";
import { checkSlotAvailability } from "@/lib/scheduling/slot-availability";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import { logger } from "@/lib/logger";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";

const whereHeld = (via: string | undefined) => (via === "text" ? "by text" : "online");

/**
 * On a direct first-reply thread, picking or confirming a time brings the
 * owner in (move-direct-chat-to-group.ts). A no-op elsewhere. Never lets a
 * group failure undo the hold that was just recorded.
 */
async function bringOwnerInForTime(conversationId: string, timeLabel: string): Promise<string> {
  try {
    const moved = await moveDirectChatToGroup({ conversationId, trigger: "time_picked", timeLabel });
    return describeMoveForAgent(moved);
  } catch (err) {
    logger.warn("request_quoted_time.move_to_group_failed", { conversationId, err: String(err) });
    return "";
  }
}

export const requestQuotedTime = createTool({
  name: "request_quoted_time",
  description:
    "The customer got an instant quote text and replied with the day and time they want (one of the offered times, or another). " +
    "Records ONE tentative hold for that quote and asks the business to confirm it. " +
    "If the quote already has a time held (picked online in the quote form, or earlier by text), nothing new is held or booked: " +
    "the same time is a no-op, and a different time is sent to the business as a change request. " +
    "Use this instead of hold_calendar_slot for instant quote customers. Relay what the result says; never promise a second time.",
  parameters: z.object({
    startIso: z
      .string()
      .describe("ISO 8601 start with offset, e.g. 2026-11-03T08:00:00-05:00 (from the offered times or check_scheduling_availability)"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.role === "provider") {
      return "Only the customer's own pick goes through this tool. The provider books with send_calendar_invite.";
    }
    const tenantId = await resolveCustomerThreadProvider(ctx);
    if (!tenantId) return "No linked business on this conversation, so there is no instant quote to hold a time for.";

    const lead = await findLatestInstantQuoteLead(tenantId, ctx.actorId);
    if (!lead) {
      return "No instant quote on file for this customer. Use check_scheduling_availability and hold_calendar_slot as usual.";
    }

    const snapshot = await providerData.getProviderSnapshot(tenantId).catch(() => null);
    const timezone = await getProviderTimezone(tenantId, snapshot?.state ?? null);
    const anchor = new Date();
    const startIso = input.startIso.trim();
    const valid = validateStartIso(startIso, anchor, timezone);
    if (!valid.ok) return valid.message;

    const scheduledAt = instantToWallClock(startIso, timezone).toISOString();
    const label = formatTimePickLabel(scheduledAt, "en");

    // Only a brand-new hold needs an open slot. With a hold already in place
    // the provider decides on the change, so skip the calendar read.
    const existing = await findRecordedTimePick(tenantId, lead.leadId);
    if (!existing) {
      const [availability, bookings] = await Promise.all([
        providerData.getRecurringAvailability(tenantId),
        providerData.getUpcomingBookings(tenantId, anchor, 14, timezone),
      ]);
      const slot = checkSlotAvailability({ startIso, durationMinutes: 60 }, availability, bookings, timezone);
      if (slot.status !== "ok") {
        return (
          `${label} is not open (${slot.reason}). Nothing was held. ` +
          "Call check_scheduling_availability and offer other open times."
        );
      }
    }

    const actor = await prisma.actor.findUnique({
      where: { id: ctx.actorId },
      select: { firstName: true },
    });

    const placed = await placeInstantQuoteHold({
      tenantId,
      leadId: lead.leadId,
      scheduledAt,
      label,
      via: "text",
      customerName: actor?.firstName?.trim() || "The customer",
      estimate: lead.estimate,
      conversationId: lead.conversationId,
      customerActorId: ctx.actorId,
    });

    if (placed.kind === "held") {
      return (
        `Held ${label} for this quote (tentative, not on the calendar yet). The business was asked to confirm. ` +
        `Tell the customer ${label} is set aside and the business will text to confirm. Do not offer other times.` +
        (await bringOwnerInForTime(ctx.conversationId, label))
      );
    }
    if (placed.kind === "duplicate") {
      return (
        `${placed.hold.label} is already held for this quote (picked ${whereHeld(placed.hold.via)}). Nothing new was booked. ` +
        "Tell the customer they're all set for that time and the business will text to confirm." +
        (await bringOwnerInForTime(ctx.conversationId, placed.hold.label))
      );
    }
    return (
      `This quote already has ${placed.hold.label} held (picked ${whereHeld(placed.hold.via)}). ` +
      `Nothing new was held or booked. The business was asked about moving it to ${label}. ` +
      `Tell the customer they're still set for ${placed.hold.label} and the business will text about switching to ${label}.` +
      (await bringOwnerInForTime(ctx.conversationId, label))
    );
  },
});
