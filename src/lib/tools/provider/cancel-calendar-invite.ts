import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { resolveInviteOrganizer } from "@/lib/calendar/invite-organizer";
import {
  loadCollectedFacts,
  mergeCollectedFacts,
  parseCalendarFacts,
} from "@/lib/calendar/calendar-facts";
import { upsertBookingCalendarInviteFromAgent } from "@/lib/calendar/booking-invite-dispatch";
import { sendCalendarCancelEmail } from "@/lib/calendar/calendar-outbound";
import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";
import { transitionBookingStatus } from "@/lib/provider/public-write";

export const cancelCalendarInvite = createTool({
  name: "cancel_calendar_invite",
  description:
    "Cancel an existing calendar invite (METHOD:CANCEL, same UID, incremented SEQUENCE). " +
    "Also cancels the linked Village booking so it leaves the active dashboard calendar. " +
    "Use only for a quote-visit .ics tracked in THIS thread. " +
    "If the customer has an accepted or in-progress booking, use mark_job_status with job_cancel and customerName instead.",
  parameters: z.object({
    eventLabel: z
      .string()
      .optional()
      .describe("Short label for the cancelled event, e.g. 'Quote visit - Nora'"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    const collected = await loadCollectedFacts(ctx.conversationId);
    const existing = parseCalendarFacts(collected);
    if (!existing) {
      return (
        "No active calendar invite found to cancel. " +
        "If this is a booked job, use mark_job_status with job_cancel instead."
      );
    }

    const attendeeEmails = existing.attendeeEmails ?? [];
    if (attendeeEmails.length === 0) {
      return "No attendee emails on file for this invite. Cannot send cancellation.";
    }

    const organizer = await resolveInviteOrganizer(ctx.tenantId, {
      uid: existing.uid,
      bookingId: existing.bookingId ?? null,
      conversationId: ctx.conversationId,
      customerEmail: attendeeEmails[0] ?? null,
    });
    if (!organizer) return "No email sender configured. Cannot send cancellation.";

    const raw = (input ?? {}) as Record<string, unknown>;
    const eventLabel =
      (typeof raw.eventLabel === "string" && raw.eventLabel.trim()) ||
      existing.title ||
      "your appointment";

    const nextSequence = existing.sequence + 1;

    const sendResult = await sendCalendarCancelEmail({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      organizerEmail: organizer.organizerEmail,
      attendeeEmails,
      uid: existing.uid,
      sequence: nextSequence,
      eventLabel,
    });

    if (!sendResult.ok) return sendResult.message;

    // Cancel the linked Village booking so GET /api/calendar drops it (status cancelled).
    const bookingId =
      existing.bookingId ??
      (typeof collected.booking_id === "string" ? collected.booking_id : null);
    if (bookingId) {
      try {
        await transitionBookingStatus(ctx.tenantId, bookingId, "job_cancel");
      } catch (err) {
        logger.warn("cancel_calendar_invite.booking_cancel_failed", {
          err: String(err),
          bookingId,
        });
      }

      try {
        await upsertBookingCalendarInviteFromAgent({
          bookingId,
          tenantId: ctx.tenantId,
          uid: existing.uid,
          sequence: nextSequence,
          customerEmail: attendeeEmails[0] ?? null,
          status: "cancelled",
        });
      } catch (err) {
        logger.warn("cancel_calendar_invite.invite_row_upsert_failed", {
          err: String(err),
          bookingId,
        });
      }
    }

    await notifyScheduleChange({
      tenantId: ctx.tenantId,
      bookingId: bookingId ?? null,
      kind: "cancel",
      summary: `Calendar invite cancelled: ${eventLabel}.`,
      sourceConversationId: ctx.conversationId,
      idempotencyKey: `cancel-invite:${existing.uid}:${nextSequence}`,
    });

    try {
      await mergeCollectedFacts(ctx.conversationId, {
        calendar_invite_cancelled: true,
        calendar_invite_sequence: nextSequence,
        calendar_invite_uid: existing.uid,
        pending_reschedule_request: null,
        ...(bookingId ? { booking_id: bookingId } : {}),
      });
    } catch (err) {
      logger.warn("cancel_calendar_invite.context_save_failed", { err: String(err) });
    }

    return `Cancelled ${eventLabel}. Customer notified by email.`;
  },
});
