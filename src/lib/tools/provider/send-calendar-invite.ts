import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { textCustomerBookingConfirmation } from "@/lib/calendar/agent-booking-confirmation-sms";
import { buildCalendarInvite, generateUid, icsToAttachment } from "@/lib/calendar/ics";
import { resolveInviteOrganizer } from "@/lib/calendar/invite-organizer";
import { saveReplyRoute } from "@/lib/email/reply-routes";
import {
  calendarCustomerKey,
  calendarFactsToRecord,
  inviteMatchesCustomer,
  loadCollectedFacts,
  mergeCollectedFacts,
  parseCalendarFacts,
  withCalendarInviteByCustomer,
} from "@/lib/calendar/calendar-facts";
import { linkCalendarInviteToEmailThread } from "@/lib/calendar/scheduling-email-thread";
import {
  describeUpcomingBooking,
  findUpcomingCustomerBookings,
  groupCustomerScope,
} from "@/lib/calendar/thread-customer-bookings";
import { upsertBookingCalendarInviteFromAgent } from "@/lib/calendar/booking-invite-dispatch";
import { syncBookingFromCalendarInvite } from "@/lib/calendar/sync-booking-from-invite";
import {
  formatRecordResult,
  type CustomerNotified,
} from "@/lib/tools/shared/record-result";
import {
  describeOutboundEmailFailure,
  sendOutboundEmail,
  type SendResult,
} from "@/lib/channels/agentmail/outbound";
import { gatewayDeps } from "@/lib/gateway/deps";
import { sendToCustomer } from "@/lib/gateway/send-to-customer";
import {
  ensureGroupCustomerName,
  loadGroupCustomerContacts,
  restrictEmailsToGroup,
  type GroupCustomerContact,
} from "@/lib/group/group-customer-contact";
import { loadProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import {
  isApprovalFresh,
  isSameSlot,
  parseSchedulingApproval,
  recordSchedulingApproval,
} from "@/lib/calendar/scheduling-approval";
import { resolveCustomerMessageEnabled } from "@/lib/provider/customer-communication-policy";
import { describeSettingBlock, settingBlockNotice } from "@/lib/settings/setting-notice";
import * as providerData from "@/lib/provider/provider-data";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import {
  buildDefaultCalendarTitle,
  normalizeAttendeeEmails,
  normalizeCalendarInviteInput,
} from "@/lib/tools/provider/normalize-calendar-invite-input";

type ResolvedAttendees = {
  emails: string[];
  resolvedCustomerName: string | null;
  /** Set in a group, where the customer is a participant rather than a lookup. */
  groupCustomer?: GroupCustomerContact | null;
  /**
   * In the provider's 1:1, the customer thread they are working (Needs You),
   * when the invite is for that customer. Gives the booking a phone, which is
   * what lets the customer's confirmation text go out.
   */
  activeCustomer?: { name: string; phoneE164: string | null } | null;
};

const firstToken = (name: string | null | undefined) =>
  name?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

/** The invite is for the active customer unless the provider named someone else. */
function isSameCustomer(named: string | null, active: string): boolean {
  return !named?.trim() || firstToken(named) === firstToken(active);
}

/**
 * In a customer_group the attendee is whoever is in the room. Never a CRM name
 * lookup: that is how another customer's address ends up on this invite.
 */
async function resolveGroupAttendees(opts: {
  tenantId: string;
  conversationId: string;
  customerName: string | null;
  explicit: string[];
}): Promise<ResolvedAttendees> {
  const contacts = await loadGroupCustomerContacts(opts.conversationId);
  const primary = contacts[0] ?? null;

  const { allowed, rejected } = restrictEmailsToGroup(opts.explicit, contacts);
  if (rejected.length > 0) {
    logger.warn("send_calendar_invite.group_attendee_rejected", {
      conversationId: opts.conversationId,
      rejected,
    });
  }

  const capturedName = await ensureGroupCustomerName({
    tenantId: opts.tenantId,
    conversationId: opts.conversationId,
    candidateName: opts.customerName,
    contacts,
  });

  return {
    emails: allowed.length > 0 ? allowed : primary?.email ? [primary.email] : [],
    resolvedCustomerName: capturedName ?? primary?.displayName ?? opts.customerName,
    groupCustomer: primary,
  };
}

/**
 * Resolve attendee email when the model omitted it: active Needs You thread →
 * lookup_customer → most recent quote customer_email for the name.
 */
async function resolveAttendeeEmails(opts: {
  tenantId: string;
  conversationId: string;
  customerName: string | null;
  explicit: string[];
}): Promise<ResolvedAttendees> {
  const active = await loadProviderActiveCustomerContext(
    opts.conversationId,
    opts.tenantId,
  );
  const activeCustomer =
    active && isSameCustomer(opts.customerName, active.contactDisplayName)
      ? { name: active.contactDisplayName, phoneE164: active.phoneE164 }
      : null;

  if (opts.explicit.length > 0) {
    return { emails: opts.explicit, resolvedCustomerName: opts.customerName, activeCustomer };
  }

  let customerName = opts.customerName;
  if (active?.email && activeCustomer) {
    return {
      emails: [active.email],
      resolvedCustomerName: customerName || active.contactDisplayName,
      activeCustomer,
    };
  }
  if (!customerName && active?.contactDisplayName) {
    customerName = active.contactDisplayName;
  }

  if (customerName) {
    const customers = await providerData.lookupCustomer(opts.tenantId, {
      name: customerName,
    });
    const hit = customers.find((c) => c.email) ?? customers[0];
    if (hit?.email) {
      return {
        emails: [hit.email],
        resolvedCustomerName:
          customerName ||
          [hit.firstName, hit.lastName].filter(Boolean).join(" ") ||
          null,
        activeCustomer,
      };
    }

    const quoteEmail = await providerData.findRecentQuoteEmailByCustomerName(
      opts.tenantId,
      customerName,
    );
    if (quoteEmail) {
      return { emails: [quoteEmail], resolvedCustomerName: customerName, activeCustomer };
    }
  }

  return { emails: [], resolvedCustomerName: customerName, activeCustomer };
}

/** Provider's personal inbox - used when the customer has no email so we still .ics them. */
async function resolveProviderEmail(tenantId: string): Promise<string | null> {
  const contact = await providerData.getProviderPublicContact(tenantId);
  if (contact?.email?.includes("@")) return contact.email.trim();

  const actor = await prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
    select: { email: true },
  });
  const actorEmail = actor?.email?.trim();
  return actorEmail?.includes("@") ? actorEmail : null;
}

function buildInviteBodyText(opts: {
  title: string;
  startIso: string;
  durationMinutes: number;
  location?: string;
  forProviderOnly: boolean;
  timezone: string;
}): string {
  return [
    opts.forProviderOnly
      ? "This job is on your Village calendar. Open the attached invite to add it to your personal calendar."
      : "You have a new appointment:",
    opts.title,
    `When: ${formatCustomerAppointmentInstant(opts.startIso, { timezone: opts.timezone })}`,
    `Duration: ${opts.durationMinutes} minutes`,
    opts.location ? `Where: ${opts.location}` : "",
    "",
    "A calendar invite is attached. Open it to add this event to your calendar.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function customerInvitesOn(tenantId: string): Promise<boolean> {
  const prefs = await prisma.providerPreferences
    .findUnique({ where: { tenantId }, select: { channelPolicy: true } })
    .catch(() => null);
  return resolveCustomerMessageEnabled(prefs?.channelPolicy ?? null, "calendarInvites");
}

export const sendCalendarInvite = createTool({
  name: "send_calendar_invite",
  description:
    "Add a job to the provider's Village calendar and send the customer an invite. " +
    "The job is saved in Village first, whatever the invite settings, so it always lands on the calendar; " +
    "if invites are off or the customer has no email, the result says so and nobody is told. " +
    "When the result starts with ASK FIRST, nothing was booked: ask the owner that one question. " +
    "When a customer attendee email is available, sends them a .ics invite (provider is CC'd). " +
    "When there is NO customer email, still creates the booking AND emails a .ics invite to the " +
    "provider's own email so it lands on their personal calendar - do not refuse for missing customer email. " +
    "Use only to book a NEW visit. Never use it to move or reschedule a visit, even one booked in the " +
    "dashboard with no invite on this thread: reschedule_calendar_invite moves existing visits. " +
    "If the customer already has an upcoming visit this refuses unless additionalVisit is true. " +
    "attendeeEmails, title, and durationMinutes are optional when resolvable: " +
    "email from lookup/active customer/recent quote, title defaults to '{name} <> {business}', " +
    "duration defaults to 60 minutes. Pass customerName to help resolve email and title.",
  parameters: z.object({
    title: z
      .string()
      .optional()
      .describe("Event title; defaults to '{customer} <> {business}'"),
    startIso: z
      .string()
      .describe(
        "ISO 8601 start datetime with timezone offset, e.g. '2026-05-25T14:00:00-04:00'",
      ),
    durationMinutes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Duration in minutes; defaults to 60"),
    attendeeEmails: z
      .array(z.string().email())
      .optional()
      .describe("Attendee email addresses; resolved from customer records when omitted"),
    customerName: z
      .string()
      .optional()
      .describe("Customer name used to look up email and default the title"),
    location: z.string().optional().describe("Event location address"),
    description: z.string().optional().describe("Event description"),
    newEvent: z
      .boolean()
      .optional()
      .describe("Set true to force a brand-new invite even if one already exists"),
    additionalVisit: z
      .boolean()
      .optional()
      .describe(
        "true only when the provider explicitly wants another visit in addition to the existing one",
      ),
    bookingId: z
      .string()
      .uuid()
      .optional()
      .describe("The job to invite the customer to, from create_job's result. Omit to book a new job here."),
    service: z
      .string()
      .optional()
      .describe("The work in the owner's words, e.g. 'moving help'. Village matches it to their menu."),
    priceCents: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Job price in CENTS when the owner gave one, e.g. $250 -> 25000"),
    confirmUnusual: z
      .boolean()
      .optional()
      .describe("true only after the owner confirmed an odd time, date or length that an ASK FIRST result asked about"),
    confirmDuplicate: z
      .boolean()
      .optional()
      .describe("true only after the owner said to add this next to the customer's other job that day"),
    sendThisOne: z
      .boolean()
      .optional()
      .describe(
        "true when customer invites are off and the owner said yes to sending this one anyway. " +
          "Their setting stays off for every other job.",
      ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const anchor = new Date();

    const snapshot = await providerData.getProviderSnapshot(ctx.tenantId);
    const timezone = await getProviderTimezone(ctx.tenantId, snapshot?.state ?? null);

    const raw = (input ?? {}) as Record<string, unknown>;
    const customerNameInput =
      typeof raw.customerName === "string" && raw.customerName.trim()
        ? raw.customerName.trim()
        : null;

    const isGroup = ctx.mode === "customer_group";
    const resolveInput = {
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      customerName: customerNameInput,
      explicit: normalizeAttendeeEmails(raw),
    };
    const {
      emails: resolvedEmails,
      resolvedCustomerName,
      groupCustomer,
      activeCustomer,
    } = isGroup
      ? await resolveGroupAttendees(resolveInput)
      : await resolveAttendeeEmails(resolveInput);

    let title =
      typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "";
    if (!title) {
      title = buildDefaultCalendarTitle(
        resolvedCustomerName,
        snapshot?.businessName ?? null,
      );
    }

    const normalized = normalizeCalendarInviteInput(
      {
        ...raw,
        title,
        attendeeEmails: resolvedEmails,
      },
      anchor,
      timezone,
    );
    if (!normalized.ok) return normalized.message;

    const {
      startIso,
      durationMinutes,
      attendeeEmails,
      description,
      location,
      newEvent,
      durationWasDefaulted,
    } = normalized.value;
    title = normalized.value.title;

    const collected = await loadCollectedFacts(ctx.conversationId);

    // A customer may only close out a slot the provider already approved. They
    // never get to pick a new time and have Village book it.
    const approval = parseSchedulingApproval(collected);
    const preApprovedSlot = Boolean(
      approval && isApprovalFresh(approval) && isSameSlot(approval, startIso),
    );
    if (isGroup && ctx.role !== "provider") {
      if (!preApprovedSlot) {
        return (
          "FAILED: only the provider can put a new time on the calendar. " +
          "Ask them privately with request_callback whether that time works, and tell the customer you asked."
        );
      }
    }

    const existing = parseCalendarFacts(collected);
    const requestedCustomerName = resolvedCustomerName ?? customerNameInput;
    const existingIsThisCustomer = existing
      ? inviteMatchesCustomer(existing, {
          customerName: requestedCustomerName,
          emails: attendeeEmails,
        })
      : false;
    const additionalVisit = raw.additionalVisit === true || raw.additionalVisit === "true";
    // A live invite for a different customer is a new event, not a duplicate.
    const forceNew =
      Boolean(newEvent) || additionalVisit || Boolean(existing && !existingIsThisCustomer);
    if (existing && !forceNew) {
      return (
        "An active calendar invite already exists for this conversation. " +
        "Use reschedule_calendar_invite to move it, or cancel_calendar_invite to cancel. " +
        "Pass additionalVisit: true only if the provider explicitly wants a separate, additional appointment."
      );
    }

    // Dashboard / mark_job flows may already have booking_id without invite facts.
    // Reuse that booking so we never double-create when the agent sends the .ics.
    // Do not reuse another customer's booking when this is a separate invite.
    const explicitBookingId =
      typeof raw.bookingId === "string" && raw.bookingId.trim() ? raw.bookingId.trim() : undefined;
    const linkedBookingId = explicitBookingId
      ? explicitBookingId
      : forceNew
      ? undefined
      : typeof collected.booking_id === "string"
        ? collected.booking_id
        : existing?.bookingId;

    // Creating, not updating: a customer who already has a visit on the books
    // almost always means "move it". Booking another one silently put a
    // duplicate job (wrong service, no price) on the calendar.
    if (!linkedBookingId) {
      const scope = groupCustomer
        ? await groupCustomerScope(ctx.conversationId)
        : {
            phones: activeCustomer?.phoneE164 ? [activeCustomer.phoneE164] : [],
            emails: attendeeEmails,
            customerName: requestedCustomerName,
          };
      const upcoming = await findUpcomingCustomerBookings(
        ctx.tenantId,
        scope,
        instantToWallClock(anchor, timezone),
      );
      // Same customer, same start: this visit is already on the calendar (often
      // the provider re-confirming the extra visit they just asked for).
      // additionalVisit means another visit, never a second copy of one.
      const requestedSlot = instantToWallClock(new Date(startIso), timezone).getTime();
      const sameSlot = upcoming.find((b) => b.scheduledAt.getTime() === requestedSlot);
      if (sameSlot) {
        const who = sameSlot.customerName ?? requestedCustomerName ?? "This customer";
        return (
          `OK: ${who} is already booked for that time (${describeUpcomingBooking(sameSlot, timezone)}). ` +
          "Nothing new was added. Confirm the existing visit."
        );
      }
      const current = additionalVisit ? undefined : upcoming[0];
      if (current) {
        const who = current.customerName ?? requestedCustomerName ?? "This customer";
        return (
          `FAILED: ${who} already has an upcoming visit (${describeUpcomingBooking(current, timezone)}), ` +
          "so no new visit was booked. To move it, use reschedule_calendar_invite. " +
          "Pass additionalVisit: true only if the provider explicitly wants another visit in addition to that one."
        );
      }
    }

    // The job goes on the calendar before anyone is emailed, so a
    // setting that blocks the invite can never block the job, and a time the
    // owner still has to confirm (10pm) never reaches the customer.
    const job = await syncBookingFromCalendarInvite({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      existingBookingId: linkedBookingId,
      title,
      startIso,
      durationMinutes,
      attendeeEmails,
      location,
      description,
      customerName: resolvedCustomerName ?? customerNameInput,
      customerPhone: groupCustomer?.phoneE164 ?? activeCustomer?.phoneE164 ?? undefined,
      timezone,
      serviceText: typeof raw.service === "string" ? raw.service : null,
      priceCents: typeof raw.priceCents === "number" ? raw.priceCents : null,
      // A slot the provider already approved for this customer is settled.
      confirmUnusual: raw.confirmUnusual === true || preApprovedSlot,
      confirmDuplicate: raw.confirmDuplicate === true || additionalVisit,
      durationWasDefaulted,
      existingIsGuess: !explicitBookingId,
    });
    if (job.status === "ask") return job.message;
    if (job.status !== "saved") {
      return formatRecordResult({
        ok: false,
        summary: `Could not add the job to the calendar: ${job.message}. Nothing was sent to anyone.`,
        record: null,
        customerNotified: null,
        next: "Tell the provider it was not booked. Do NOT say it is on the calendar.",
      });
    }
    const bookingId = job.bookingId;
    const notices: CustomerNotified[] = [];

    const scheduleOnly = attendeeEmails.length === 0;
    const providerEmail = scheduleOnly
      ? await resolveProviderEmail(ctx.tenantId)
      : null;

    let uid: string;
    const sequence = 0;
    /** True when we emailed a real .ics (customer and/or provider). */
    let icsEmailed = false;
    let providerInviteEmailedTo: string | null = null;

    // The provider's own inbox, or the shared replies address with a code
    // derived from this UID (providers without an inbox send through Resend).
    const newUid = generateUid();
    const organizer = await resolveInviteOrganizer(ctx.tenantId, {
      uid: newUid,
      bookingId,
      customerEmail: attendeeEmails[0] ?? null,
    });

    // Placeholder until an invite actually goes out; replaced below.
    uid = `village-schedule-${crypto.randomUUID()}@village.example.com`;
    let customerInviteBlocked: string | null = null;
    // P7/A8: with customer invites off, the customer hears nothing about this
    // job (no invite, no fallback text), and the reply says so.
    // The owner asking for this one invite overrides their toggle once.
    const ownerRequested = input.sendThisOne === true;
    const invitesOn = isGroup || ownerRequested || (await customerInvitesOn(ctx.tenantId));

    if (!invitesOn) {
      customerInviteBlocked = "customer invites are off in your settings";
      notices.push({ channel: "invite", status: "suppressed", messageId: null, reason: "setting_off" });
    } else if (!scheduleOnly && !organizer) {
      customerInviteBlocked = "no email sender is set up for this business";
      notices.push({ channel: "invite", status: "failed", messageId: null, reason: "no_sender" });
    } else if (!scheduleOnly && organizer) {
      const built = buildCalendarInvite({
        uid: newUid,
        title,
        startIso,
        durationMinutes,
        organizerEmail: organizer.organizerEmail,
        attendees: attendeeEmails,
        description,
        location,
      });
      uid = built.uid;
      const attachment = icsToAttachment(built.ics);

      for (const email of attendeeEmails) {
        // Through the Customer Message Gateway: settings,
        // dedupe, the app re-entry check, quiet hours, cap, record.
        const gw = await sendToCustomer(
          {
            tenantId: ctx.tenantId,
            kind: "calendar_invite",
            channel: "email",
            to: email,
            ...(ownerRequested ? { ownerRequested: true } : {}),
            subject: `Invitation: ${title}`,
            body: buildInviteBodyText({
              title,
              startIso,
              durationMinutes,
              location,
              forProviderOnly: false,
              timezone,
            }),
            conversationId: ctx.conversationId,
            bookingId,
            slot: instantToWallClock(new Date(startIso), timezone).toISOString(),
            email: {
              trigger: "calendar_invite",
              attachments: [
                {
                  filename: attachment.filename,
                  contentBase64: attachment.content,
                  contentType: attachment.contentType,
                },
              ],
              ccProviderEmail: true,
              ...(organizer.replyCode ? { replyCode: organizer.replyCode } : {}),
            },
          },
          gatewayDeps,
        );
        const sendResult: SendResult =
          gw.status === "sent"
            ? { status: "sent", messageId: gw.externalId ?? "", threadId: gw.threadId ?? "" }
            : gw.status === "deferred"
              ? { status: "queued", messageId: "", threadId: "", reason: gw.reason }
              : {
                  status: gw.status === "held" ? "blocked" : "suppressed",
                  messageId: "",
                  threadId: "",
                  reason: gw.reason,
                };

        if (sendResult.status !== "sent" && sendResult.status !== "queued") {
          // The job is already saved; say exactly what the customer did not get.
          customerInviteBlocked = describeOutboundEmailFailure(sendResult, `Calendar invite to ${email}`);
          notices.push({
            channel: "invite",
            status:
              sendResult.status === "suppressed" ||
              sendResult.reason === "setting_off" ||
              sendResult.reason === "message_off"
                ? "suppressed"
                : "failed",
            messageId: null,
            reason: "reason" in sendResult && typeof sendResult.reason === "string" ? sendResult.reason : sendResult.status,
          });
          break;
        }
        icsEmailed = true;
        notices.push({
          channel: "invite",
          status: sendResult.status,
          messageId: "messageId" in sendResult && typeof sendResult.messageId === "string" ? sendResult.messageId : null,
        });

        // AgentMail returns the thread; Resend has none yet, so the reply code
        // is pointed at the customer's email conversation instead.
        if (sendResult.threadId || (organizer.replyCode && sendResult.status === "sent")) {
          try {
            const emailConversationId = await linkCalendarInviteToEmailThread({
              tenantId: ctx.tenantId,
              agentmailThreadId: sendResult.threadId || null,
              customerEmail: email,
              facts: {
                uid,
                sequence,
                title,
                startIso,
                durationMinutes,
                attendeeEmails,
                location,
                description,
                bookingId,
              },
              providerConversationId: ctx.conversationId,
            });
            if (organizer.replyCode) {
              await saveReplyRoute({
                code: organizer.replyCode,
                tenantId: ctx.tenantId,
                kind: "calendar_invite",
                conversationId: emailConversationId,
              });
            }
          } catch (err) {
            logger.warn("send_calendar_invite.thread_link_failed", {
              err: String(err),
              threadId: sendResult.threadId,
            });
          }
        }
      }
    }
    // The owner's own copy is not a customer notice, so it goes out even with
    // customer invites off.
    if (scheduleOnly && organizer && providerEmail) {
      // No customer email - still .ics the provider so it hits their personal calendar.
      const built = buildCalendarInvite({
        uid: newUid,
        title,
        startIso,
        durationMinutes,
        organizerEmail: organizer.organizerEmail,
        attendees: [providerEmail],
        description,
        location,
      });
      uid = built.uid;
      const attachment = icsToAttachment(built.ics);

      const sendResult = await sendOutboundEmail({
        tenantId: ctx.tenantId,
        toEmail: providerEmail,
        conversationId: ctx.conversationId,
        subject: `On your calendar: ${title}`,
        bodyText: buildInviteBodyText({
          title,
          startIso,
          durationMinutes,
          location,
          forProviderOnly: true,
          timezone,
        }),
        attachments: [
          {
            filename: attachment.filename,
            content: Buffer.from(attachment.content, "base64"),
            contentType: attachment.contentType,
          },
        ],
        trigger: "welcome",
        // Provider is already the To: - do not CC them again.
        ccProviderEmail: false,
      });

      if (sendResult.status !== "sent") {
        logger.warn("send_calendar_invite.provider_ics_failed", {
          err: describeOutboundEmailFailure(sendResult, `Calendar invite to ${providerEmail}`),
          tenantId: ctx.tenantId,
        });
        // Fall through: Village booking can still succeed even if personal .ics fails.
      } else {
        icsEmailed = true;
        providerInviteEmailedTo = providerEmail;
      }
    }

    // For schedule-only, keep customer attendee list empty in facts; store provider
    // email separately via invite row when we emailed them so reschedule can find a UID.
    const inviteFacts = {
      uid,
      sequence,
      title,
      startIso,
      durationMinutes,
      attendeeEmails: scheduleOnly && providerInviteEmailedTo
        ? [providerInviteEmailedTo]
        : attendeeEmails,
      location,
      description,
      bookingId: bookingId as string | undefined,
    };

    // Bridge to booking_calendar_invites whenever we have a real .ics UID.
    if (inviteFacts.bookingId && icsEmailed) {
      try {
        await upsertBookingCalendarInviteFromAgent({
          bookingId: inviteFacts.bookingId,
          tenantId: ctx.tenantId,
          uid,
          sequence: 0,
          customerEmail: attendeeEmails[0] ?? providerInviteEmailedTo ?? null,
          status: "active",
        });
      } catch (err) {
        logger.warn("send_calendar_invite.invite_row_upsert_failed", {
          err: String(err),
          bookingId: inviteFacts.bookingId,
        });
      }
    }

    const customerKey = calendarCustomerKey({
      name: requestedCustomerName ?? title,
      email: attendeeEmails[0] ?? providerInviteEmailedTo,
    });

    try {
      await mergeCollectedFacts(ctx.conversationId, {
        ...calendarFactsToRecord(inviteFacts),
        ...withCalendarInviteByCustomer(collected, customerKey, inviteFacts),
      });
    } catch (err) {
      logger.warn("send_calendar_invite.context_save_failed", {
        err: String(err),
      });
    }

    // Booking this slot is itself the approval. Recording it means the next turn
    // does not re-ask whether the provider is ok with a time they just booked.
    if (inviteFacts.bookingId) {
      try {
        await recordSchedulingApproval(ctx.conversationId, {
          startIso,
          durationMinutes,
          customerKey,
          overrideApproved: true,
          approvedAt: new Date().toISOString(),
          approvedByActorId: ctx.actorId,
        });
      } catch (err) {
        logger.warn("send_calendar_invite.approval_save_failed", {
          err: String(err),
        });
      }
    }

    // The .ics is email-only, so without this the customer's sole confirmation
    // is an email. Skipped in a group, where the thread reply already confirms
    // it, and when the owner's invite setting stopped the invite (P7: a toggle
    // that is off means no notice at all, not a text instead).
    if (!isGroup && !customerInviteBlocked) {
      const sms = await textCustomerBookingConfirmation({
        tenantId: ctx.tenantId,
        bookingId,
        startIso,
        timezone,
        businessName: snapshot?.businessName ?? null,
        location,
        ...(ownerRequested ? { ownerRequested: true } : {}),
      });
      notices.push(
        sms.status === "sent"
          ? // Handed to the sender; the delivery record lands after this turn.
            { channel: "sms", status: "queued", messageId: null }
          : { channel: "sms", status: "suppressed", messageId: null, reason: sms.reason },
      );
    }

    const when = formatCustomerAppointmentInstant(startIso, { timezone });
    // A setting that stopped the invite is explained once per thread per week.
    const settingNoticeLine = !invitesOn
      ? describeSettingBlock({
          notice: await settingBlockNotice({
            tenantId: ctx.tenantId,
            conversationId: ctx.conversationId,
            setting: "calendarInvites",
            timezone,
          }),
          settingLabel: "customer invites",
          what: "put the job on your calendar",
          sendThisOne: `call send_calendar_invite again with bookingId ${bookingId} and sendThisOne: true`,
        })
      : null;
    const delivered = notices.filter((n) => n.status === "sent" || n.status === "queued");
    const warnings = durationWasDefaulted ? ["duration_defaulted_60"] : [];
    const record = {
      bookingId,
      created: job.created,
      calendarVisible: job.calendarVisible,
      title,
      when,
      durationMinutes,
      uid: icsEmailed ? uid : null,
      providerInviteEmailedTo,
    };

    const sentInvite = notices.find((n) => n.channel === "invite" && (n.status === "sent" || n.status === "queued"));
    const sms = notices.find((n) => n.channel === "sms");
    const gotParts = [
      ...(sentInvite ? [`an invite at ${attendeeEmails.join(", ")} (${sentInvite.status})`] : []),
      ...(sms?.status === "queued" ? ["a confirmation text (queued)"] : []),
    ];
    const smsNote =
      sms && sms.status !== "queued"
        ? sms.reason === "no_customer_phone"
          ? " Not texted: no phone on file for them."
          : " Not texted (their number is unreachable or opted out)."
        : "";
    const noInviteNote = scheduleOnly
      ? " No invite to them: no email on file for them." +
        (providerInviteEmailedTo ? ` A calendar invite went to you at ${providerInviteEmailedTo}.` : "")
      : "";
    const notifiedLine =
      delivered.length > 0
        ? `The customer was sent ${gotParts.join(" and ")}.${smsNote}${noInviteNote}`
        : customerInviteBlocked
          ? `The customer was NOT notified: ${customerInviteBlocked}`
          : `The customer was NOT notified.${smsNote}${noInviteNote}`;

    return formatRecordResult({
      ok: true,
      summary:
        `${job.created ? "Added" : "Updated"} ${title} on the Village calendar for ${when} ` +
        `(${durationMinutes} min). ${notifiedLine}`,
      record,
      customerNotified: notices.length > 0 ? notices : null,
      ...(customerInviteBlocked ? { blockedBy: customerInviteBlocked } : {}),
      warnings,
      next:
        "Reply with exactly what happened: date, time, customer, and what the customer received per customerNotified. " +
        "Never say they were texted or emailed unless a notice shows sent or queued." +
        (settingNoticeLine ? ` ${settingNoticeLine}` : customerInviteBlocked ? " Say in one line why the customer wasn't notified." : "") +
        (durationWasDefaulted ? " Mention it is set for an hour." : ""),
    });
  },
});
