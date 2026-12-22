// Shared outbound calendar update/cancel email helpers for provider tools.

import {
  buildCalendarUpdate,
  buildCalendarCancel,
  icsToAttachment,
} from "@/lib/calendar/ics";
import { type CalendarInviteFacts } from "@/lib/calendar/calendar-facts";
import { linkCalendarInviteToEmailThread } from "@/lib/calendar/scheduling-email-thread";
import {
  describeOutboundEmailFailure,
  sendOutboundEmail,
  type SendResult,
} from "@/lib/channels/agentmail/outbound";
import { gatewayDeps } from "@/lib/gateway/deps";
import { sendToCustomer } from "@/lib/gateway/send-to-customer";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import { parseReplyCode } from "@/lib/email/reply-routes";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";

type CalendarEmailOpts = {
  tenantId: string;
  conversationId: string;
  organizerEmail: string;
  attendeeEmails: string[];
  title: string;
  startIso: string;
  durationMinutes: number;
  location?: string;
  description?: string;
  uid: string;
  sequence: number;
  timezone: string;
  providerConversationId?: string;
  /** The Village job this invite is for; lets the gateway debounce moves. */
  bookingId?: string | null;
};

export async function sendCalendarUpdateEmail(
  opts: CalendarEmailOpts,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const ics = buildCalendarUpdate({
    uid: opts.uid,
    sequence: opts.sequence,
    title: opts.title,
    startIso: opts.startIso,
    durationMinutes: opts.durationMinutes,
    organizerEmail: opts.organizerEmail,
    attendees: opts.attendeeEmails,
    description: opts.description,
    location: opts.location,
  });

  const attachment = icsToAttachment(ics, "invite.ics");

  for (const email of opts.attendeeEmails) {
    // Through the gateway as an invite_update: it waits three
    // minutes, a newer move replaces it, and a move back to the time the
    // customer already has sends nothing.
    const gw = await sendToCustomer(
      {
        tenantId: opts.tenantId,
        kind: "invite_update",
        channel: "email",
        to: email,
        subject: `Updated: ${opts.title}`,
        body: [
        "Your appointment has been rescheduled:",
        opts.title,
        `When: ${formatCustomerAppointmentInstant(opts.startIso, { timezone: opts.timezone })}`,
        `Duration: ${opts.durationMinutes} minutes`,
        opts.location ? `Where: ${opts.location}` : "",
        "",
        "An updated calendar invite is attached.",
      ]
        .filter(Boolean)
        .join("\n"),
        conversationId: opts.conversationId ?? null,
        bookingId: opts.bookingId ?? null,
        slot: instantToWallClock(new Date(opts.startIso), opts.timezone).toISOString(),
        messageType: "scheduleChanges",
        email: {
          trigger: "schedule_change",
          attachments: [
            {
              filename: attachment.filename,
              contentBase64: attachment.content,
              contentType: attachment.contentType,
            },
          ],
          ccProviderEmail: true,
          // Organizer is replies+{code}@ when the provider sends through Resend.
          ...(parseReplyCode([opts.organizerEmail]) ? { replyCode: parseReplyCode([opts.organizerEmail])! } : {}),
        },
      },
      gatewayDeps,
    );
    // Merged (a newer move or a move back) and deferred (waiting out the
    // debounce or quiet hours) are both fine outcomes for the caller.
    const sendResult: SendResult =
      gw.status === "sent"
        ? { status: "sent", messageId: gw.externalId ?? "", threadId: gw.threadId ?? "" }
        : gw.status === "deferred" || gw.status === "merged"
          ? { status: "queued", messageId: "", threadId: "", reason: gw.reason }
          : { status: gw.status === "held" ? "blocked" : "suppressed", messageId: "", threadId: "", reason: gw.reason };

    if (sendResult.status !== "sent" && sendResult.status !== "queued") {
      return {
        ok: false,
        message: describeOutboundEmailFailure(
          sendResult,
          `Updated calendar invite to ${email}`,
        ),
      };
    }

    if (sendResult.threadId) {
      const facts: CalendarInviteFacts = {
        uid: opts.uid,
        sequence: opts.sequence,
        title: opts.title,
        startIso: opts.startIso,
        durationMinutes: opts.durationMinutes,
        attendeeEmails: opts.attendeeEmails,
        location: opts.location,
        description: opts.description,
      };
      await linkCalendarInviteToEmailThread({
        tenantId: opts.tenantId,
        agentmailThreadId: sendResult.threadId,
        customerEmail: email,
        facts,
        providerConversationId: opts.providerConversationId,
      });
    }
  }

  return { ok: true };
}

type CalendarCancelEmailOpts = {
  tenantId: string;
  conversationId: string;
  organizerEmail: string;
  attendeeEmails: string[];
  uid: string;
  sequence: number;
  eventLabel: string;
};

export async function sendCalendarCancelEmail(
  opts: CalendarCancelEmailOpts,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const ics = buildCalendarCancel({
    uid: opts.uid,
    sequence: opts.sequence,
    organizerEmail: opts.organizerEmail,
    attendees: opts.attendeeEmails,
  });

  const attachment = icsToAttachment(ics, "cancel.ics");
  attachment.contentType = "text/calendar; method=CANCEL; charset=UTF-8";

  for (const email of opts.attendeeEmails) {
    const sendResult = await sendOutboundEmail({
      tenantId: opts.tenantId,
      toEmail: email,
      conversationId: opts.conversationId,
      subject: `Cancelled: ${opts.eventLabel}`,
      bodyText: [
        `The following appointment has been cancelled: ${opts.eventLabel}`,
        "",
        "The attached calendar update will remove it from your calendar.",
      ].join("\n"),
      attachments: [
        {
          filename: attachment.filename,
          content: Buffer.from(attachment.content, "base64"),
          contentType: attachment.contentType,
        },
      ],
      trigger: "schedule_change",
      messageType: "scheduleChanges",
      ccProviderEmail: true,
      // Organizer is replies+{code}@ when the provider sends through Resend.
      replyCode: parseReplyCode([opts.organizerEmail]) ?? undefined,
    });

    if (sendResult.status !== "sent" && sendResult.status !== "queued") {
      return {
        ok: false,
        message: describeOutboundEmailFailure(
          sendResult,
          `Cancellation to ${email}`,
        ),
      };
    }
  }

  return { ok: true };
}

export function formatRescheduleConfirmation(
  customerLabel: string,
  startIso: string,
  timezone: string,
): string {
  const when = formatCustomerAppointmentInstant(startIso, { timezone });
  return `Moved ${customerLabel} to ${when}, invite updated.`;
}

export function formatPendingRescheduleMessage(
  customerLabel: string,
  originalStartIso: string | undefined,
  newStartIso: string,
  reason: string,
  timezone: string,
): string {
  const fmt = (iso: string | undefined) =>
    iso
      ? formatCustomerAppointmentInstant(iso, { timezone })
      : "the current time";

  return (
    `Reschedule needs your OK: ${customerLabel} from ${fmt(originalStartIso)} to ${fmt(newStartIso)}. ` +
    `${reason} Reply yes to confirm or suggest another time.`
  );
}
