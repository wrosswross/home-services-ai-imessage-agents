import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { buildCalendarInvite, generateUid, icsToAttachment } from "@/lib/calendar/ics";
import { resolveInviteOrganizer } from "@/lib/calendar/invite-organizer";
import {
  calendarFactsToRecord,
  loadCollectedFacts,
  mergeCollectedFacts,
  parseCalendarFacts,
} from "@/lib/calendar/calendar-facts";
import { linkCalendarInviteToEmailThread } from "@/lib/calendar/scheduling-email-thread";
import {
  describeOutboundEmailFailure,
  sendOutboundEmail,
} from "@/lib/channels/agentmail/outbound";
import { requireCtx } from "@/lib/context";
import { findLatestInstantQuoteLead } from "@/lib/instant-quote/hold-ledger";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";
import { checkSlotAvailability } from "@/lib/scheduling/slot-availability";
import { validateStartIso } from "@/lib/scheduling/resolve-relative-date";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";

export const holdCalendarSlot = createTool({
  name: "hold_calendar_slot",
  description:
    "Hold an open appointment slot by sending a calendar invite to the homeowner. " +
    "Call ONLY after check_scheduling_availability confirmed the slot is open AND the homeowner picked a time. " +
    "The invite is sent as a tentative hold; tell them the team will confirm shortly. " +
    "Requires the homeowner's email on file or attendeeEmail in the call.",
  parameters: z.object({
    startIso: z
      .string()
      .describe("ISO 8601 start datetime from check_scheduling_availability"),
    durationMinutes: z
      .number()
      .int()
      .positive()
      .default(60)
      .describe("Visit duration in minutes"),
    title: z
      .string()
      .optional()
      .describe("Event title; defaults to a service visit with the provider"),
    attendeeEmail: z
      .string()
      .email()
      .optional()
      .describe("Homeowner email; defaults to the sender's email on this thread"),
    location: z.string().optional().describe("Service address if known"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const linkedProviderProfileId = await resolveCustomerThreadProvider(ctx);

    if (!linkedProviderProfileId) {
      return "Cannot hold a slot without a linked provider on this conversation.";
    }

    const tenantId = linkedProviderProfileId;
    // An instant quote lead has exactly one booking path (its hold ledger). A
    // calendar hold here would be a second entry for the same job.
    if (await findLatestInstantQuoteLead(tenantId, ctx.actorId)) {
      return (
        "This customer has an instant quote on file. Do not hold a slot here. " +
        "Call request_quoted_time with the time they picked so the quote keeps one booking."
      );
    }
    const anchor = new Date();
    const snapshot = await providerData.getProviderSnapshot(tenantId);
    const timezone = await getProviderTimezone(tenantId, snapshot?.state ?? null);
    const businessName = snapshot?.businessName ?? "your service provider";

    const startIso = input.startIso.trim();
    const rangeCheck = validateStartIso(startIso, anchor, timezone);
    if (!rangeCheck.ok) return rangeCheck.message;

    const durationMinutes = input.durationMinutes ?? 60;
    const [availability, bookings] = await Promise.all([
      providerData.getRecurringAvailability(tenantId),
      providerData.getUpcomingBookings(tenantId, anchor, 14, timezone),
    ]);

    const slotCheck = checkSlotAvailability(
      { startIso, durationMinutes },
      availability,
      bookings,
      timezone,
    );

    if (slotCheck.status !== "ok") {
      return (
        `That time is no longer available (${slotCheck.reason}). ` +
        "Call check_scheduling_availability again and offer other open slots."
      );
    }

    const actor = await prisma.actor.findUnique({
      where: { id: ctx.actorId },
      select: { email: true, firstName: true, lastName: true },
    });

    const attendeeEmail = input.attendeeEmail ?? actor?.email ?? null;
    if (!attendeeEmail) {
      return "I need an email address to send the calendar invite. Ask the homeowner for one.";
    }

    const collected = await loadCollectedFacts(ctx.conversationId);
    const existing = parseCalendarFacts(collected);
    if (existing) {
      return (
        "A calendar invite is already on this thread. " +
        "Use reschedule_calendar_invite if they want a different time."
      );
    }

    const newUid = generateUid();
    const organizer = await resolveInviteOrganizer(tenantId, {
      uid: newUid,
      conversationId: ctx.conversationId,
      customerEmail: attendeeEmail,
    });
    if (!organizer) {
      return "No email sender configured for this provider. Cannot send a calendar invite.";
    }

    const customerFirstName = actor?.firstName?.trim() || "there";
    const title = input.title?.trim() || `Service visit with ${businessName}`;
    const holdNote =
      "We're holding this time for you. The team will circle back shortly to confirm.";
    const description = [holdNote, input.location ? `Location: ${input.location}` : ""]
      .filter(Boolean)
      .join("\n");

    const { uid, ics } = buildCalendarInvite({
      uid: newUid,
      title,
      startIso,
      durationMinutes,
      organizerEmail: organizer.organizerEmail,
      attendees: [attendeeEmail],
      description,
      location: input.location,
    });

    const attachment = icsToAttachment(ics);
    const inviteFacts = {
      uid,
      sequence: 0,
      title,
      startIso,
      durationMinutes,
      attendeeEmails: [attendeeEmail],
      location: input.location,
      description,
    };

    const sendResult = await sendOutboundEmail({
      tenantId,
      toEmail: attendeeEmail,
      conversationId: ctx.conversationId,
      subject: `Invitation: ${title}`,
      bodyText: [
        `Hi ${customerFirstName},`,
        "",
        holdNote,
        "",
        title,
        `When: ${formatCustomerAppointmentInstant(startIso, { timezone })}`,
        `Duration: ${durationMinutes} minutes`,
        input.location ? `Where: ${input.location}` : "",
        "",
        "A calendar invite is attached. Open it to add this event to your calendar.",
      ]
        .filter(Boolean)
        .join("\n"),
      attachments: [
        {
          filename: attachment.filename,
          content: Buffer.from(attachment.content, "base64"),
          contentType: attachment.contentType,
        },
      ],
      trigger: "calendar_invite",
      messageType: "calendarInvites",
      ccProviderEmail: true,
      replyCode: organizer.replyCode,
      idempotencyKey: `calendar-invite:${newUid}:${attendeeEmail}`,
    });

    if (sendResult.status !== "sent" && sendResult.status !== "queued") {
      return describeOutboundEmailFailure(sendResult, `Calendar invite to ${attendeeEmail}`);
    }

    if (sendResult.threadId) {
      try {
        await linkCalendarInviteToEmailThread({
          tenantId,
          agentmailThreadId: sendResult.threadId,
          customerEmail: attendeeEmail,
          facts: inviteFacts,
          providerConversationId: ctx.conversationId,
        });
      } catch (err) {
        logger.warn("hold_calendar_slot.thread_link_failed", {
          err: String(err),
          threadId: sendResult.threadId,
        });
      }
    }

    try {
      await mergeCollectedFacts(ctx.conversationId, calendarFactsToRecord(inviteFacts));
    } catch (err) {
      logger.warn("hold_calendar_slot.context_save_failed", { err: String(err) });
    }

    return (
      `Calendar invite sent to ${attendeeEmail} for the requested slot. ` +
      "Tell the homeowner we're holding the time and will confirm shortly."
    );
  },
});
