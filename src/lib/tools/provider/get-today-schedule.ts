import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";
import {
  canSeeJobTotal,
  isCrewFacingMode,
} from "@/lib/crew/pay-visibility";
import { getAssignedJobDaySchedule } from "@/lib/provider/crew-assigned-schedule";
import { formatBookingAddress, formatBookingLocationLine } from "@/lib/delivery/booking-location";
import {
  formatBookingSlotLabel,
  getProviderTimezone,
  getZonedParts,
} from "@/lib/scheduling/timezone";
import { instantToWallClock, wallClockTodayWindow } from "@/lib/scheduling/wall-clock";
import { logger } from "@/lib/logger";
import { buildDayCard, loadBookingPayStates } from "@/lib/provider/day-card";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import {
  toolResultWithUi,
  type ToolHandlerResult,
  type ToolUiOutput,
} from "@/lib/tools/shared/tool-ui-output";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function formatScheduleForSms(
  rows: providerData.BookingRow[],
  timezone: string,
  includeQuotedAmount: boolean,
  /** App chat with the day card: plain addresses, no map URLs (the card has Directions). */
  withMapLinks = true,
): string {
  const lines = rows.map((b) => {
    const time = formatBookingSlotLabel(new Date(b.scheduledAt), timezone);
    const customer = b.customerFirstName ?? "Customer";
    const parts = {
      addressLine1: b.addressLine1,
      city: b.city,
      state: b.state,
      zip: b.zip,
    };
    const addr = withMapLinks ? formatBookingLocationLine(parts) : formatBookingAddress(parts);
    const amount =
      includeQuotedAmount && b.quotedAmountCents
        ? ` - $${(b.quotedAmountCents / 100).toFixed(0)}`
        : "";
    const service = b.serviceCategoryName ? ` (${b.serviceCategoryName})` : "";
    const statusNote =
      b.status !== "requested" && b.status !== "accepted"
        ? ` [${b.status}]`
        : "";
    return `${time} - ${customer}${statusNote}${service} - ${addr}${amount}`;
  });
  return lines.join("\n");
}

/**
 * For crew_dm / team_group, quoted amounts are job revenue figures. Only
 * include them when ProviderProfile.crewPayVisibility is own_pay_and_total.
 * Provider / customer modes keep existing behavior (amounts included).
 */
export async function shouldIncludeQuotedAmountForCtx(mode: string, tenantId: string): Promise<boolean> {
  if (!isCrewFacingMode(mode)) return true;
  const visibility = await providerData.getCrewPayVisibility(tenantId);
  return canSeeJobTotal(visibility);
}

/** Crew in crew_dm / team_group see assigned JobDays. Owner in those threads sees the full book. */
export function shouldUseAssignedSchedule(mode: string, role: string): boolean {
  return isCrewFacingMode(mode) && role === "crew";
}

export const getTodaySchedule = createTool({
  name: "get_today_schedule",
  description:
    "The day's book: today's jobs in chronological order, including " +
    "completed and paid-out jobs (tagged in the result). Excludes cancelled. " +
    "Includes the calendar time (wall-clock, not timezone-shifted), customer first name, " +
    "full address plus an Apple Maps URL (copy that URL so the address is tappable), " +
    "and quoted amount when set. " +
    "Call for what's on today / the book. Not for what needs a decision, unread texts, or a morning rundown. " +
    "Crew results are jobs assigned to the sender. When the business owner asks in a crew group, return the full book. " +
    "Returns at most 20 bookings.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const timezone = await getProviderTimezone(ctx.tenantId);
    const now = new Date();
    // Crew JobDay slots are wall-clock digits too, so they share the owner's
    // window: today's date in the provider's zone, 00:00Z to the next 00:00Z.
    const { dayStart, dayEnd } = wallClockTodayWindow(now, timezone);
    const crewView = shouldUseAssignedSchedule(ctx.mode, ctx.role);
    // The day card (with the day's total) is for the owner's own app chat only:
    // never SMS, crew threads or team groups, where totals may be hidden.
    const withCard = !crewView && ctx.mode === "provider_dm" && ctx.channel === "app";
    const rows = crewView
      ? await getAssignedJobDaySchedule({
          tenantId: ctx.tenantId,
          actorId: ctx.actorId,
          from: dayStart,
          to: dayEnd,
        })
      : await providerData.getTodaysBookings(ctx.tenantId, now);
    if (rows.length === 0) {
      const nowParts = getZonedParts(now, timezone);
      const monthDay = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        month: "short",
        day: "numeric",
      }).format(now);
      const text = `No bookings scheduled for ${DAY_NAMES[nowParts.dayOfWeek]} ${monthDay}.`;
      return withCard
        ? toolResultWithUi(text, await ownerDayCard(ctx, [], now, timezone))
        : text;
    }
    const includeQuotedAmount = await shouldIncludeQuotedAmountForCtx(
      ctx.mode,
      ctx.tenantId,
    );
    if (!withCard) return formatScheduleForSms(rows, timezone, includeQuotedAmount);
    const card = await ownerDayCard(ctx, rows, now, timezone);
    if (!card) return formatScheduleForSms(rows, timezone, includeQuotedAmount);
    const text = [
      formatScheduleForSms(rows, timezone, includeQuotedAmount, false),
      "The day card in the app shows these jobs with a Directions button for the next stop. Do not paste map links.",
    ].join("\n");
    return toolResultWithUi(text, card);
  },
});

/** The 3A day card for the owner. Fail-soft: a card error drops only the card. */
async function ownerDayCard(
  ctx: { tenantId: string; conversationId: string },
  rows: providerData.BookingRow[],
  now: Date,
  timezone: string,
): Promise<ToolUiOutput | null> {
  try {
    const [pay, language] = await Promise.all([
      loadBookingPayStates(
        ctx.tenantId,
        rows.map((r) => r.id),
      ),
      loadCardLanguage(ctx.tenantId, ctx.conversationId),
    ]);
    return buildDayCard({
      bookings: rows,
      paidBookingIds: pay.paid,
      refundedBookingIds: pay.refunded,
      partlyRefundedBookingIds: pay.partlyRefunded,
      wallNow: instantToWallClock(now, timezone),
      timezone,
      language,
    });
  } catch (err) {
    logger.warn("get_today_schedule.card_failed", {
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
