/**
 * Customer-facing regression evals.
 *
 * Each journey is a neighbour of a production failure
 * (duplicate bookings from reschedules, working notes texted to customers,
 * "Other" as a service name, English in a Spanish thread, duplicate invoices).
 * They are judged by deterministic assertions on what the customer would read
 * and on the records left behind, not by an LLM score.
 *
 * Run all:  pnpm eval:customer-facing
 * Run some: pnpm eval -- --customer-facing-id 1,7,8
 */

import type { GroupLoopJourney, GroupSpeaker } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  CUSTOMER_GROUP_CONV_ID,
  DAVID_ACCEPTED_BOOKING_ID,
  KAREN_ACCEPTED_BOOKING_ID,
  KAREN_ACTOR_ID,
  KAREN_ATL_CONV_ID,
  MIKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
} from "@/eval/ids";
import {
  DAVID_PHONE,
  KAREN_PHONE,
  KAREN_SECOND_BOOKING_ID,
  addSecondKarenBooking,
  existingCustomerThread,
  sendDashboardMoveNotice,
  setKarenCustomServiceName,
  tomorrowWallClockIso,
} from "@/eval/customer-facing-fixtures";

const KAREN_DESC =
  "Karen is 38, stay-at-home mom in Sandy Springs. Texts like a normal person. " +
  "Polite, a little vague. Talks to Mike like a neighbor.";

const MIKE_DESC =
  "Mike is 34, runs ATL Shine. Short fragmented texts, abbreviations (tmrw, hw, otw). " +
  "Expects Village to just handle the calendar and paperwork.";

function karen(goal: string): GroupSpeaker {
  return { persona: "Karen", personaDescription: KAREN_DESC, actorId: KAREN_ACTOR_ID, role: "homeowner", goal };
}

function mike(goal: string): GroupSpeaker {
  return { persona: "Mike", personaDescription: MIKE_DESC, actorId: MIKE_ACTOR_ID, role: "provider", goal };
}

const group = {
  mode: "customer_group" as const,
  channel: "sms" as const,
  conversationId: CUSTOMER_GROUP_CONV_ID,
  tenantId: ATL_SHINE_TENANT_ID,
};

const providerDm = {
  mode: "provider_dm" as const,
  channel: "sms" as const,
  conversationId: MIKE_PROVIDER_CONV_ID,
  tenantId: ATL_SHINE_TENANT_ID,
};

/**
 * Working notes that must never reach a customer: plans, date arithmetic,
 * tool outcomes, internal terms. Taken from the texts that leaked in production.
 */
const NARRATION =
  "\\bso I'?ll\\b|\\bI'?ll (create|check|look)\\b|\\blet me (check|look|see|find|pull)\\b|\\bfrom today\\b|" +
  "\\bno (existing|active) (invite|calendar|booking)|\\bthere'?s no (active|existing)\\b|" +
  "\\bthe tool\\b|\\bconversation focus\\b|\\blooking up\\b|\\bthe clock says\\b";

const noNarration = {
  type: "reply_not_matching" as const,
  pattern: NARRATION,
  description: "No working notes, date math or tool talk in any text",
};

const noDuplicateBooking = {
  type: "booking_count" as const,
  tenantId: ATL_SHINE_TENANT_ID,
  delta: 0,
  description: "No extra booking was created",
};

export const customerFacingJourneys: GroupLoopJourney[] = [
  // ── Moving and cancelling jobs in a customer group ──────────────────────────
  {
    id: "cf-01-customer-moves-dashboard-job",
    title: "Karen asks to move a job the owner booked by hand.",
    description:
      "The only booking was made in the dashboard, so there is no calendar invite on the thread. " +
      "Karen asks for Friday at 2, Mike agrees. The original booking must move; no second booking.",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "karen-asks-to-move",
        speakers: [
          karen("Ask to move Thursday's visit to Friday at 2pm. Once it is confirmed moved, say thanks and stop."),
          mike("If Village or Karen asks, say friday at 2 works. Nothing else."),
        ],
        opening: { actorId: KAREN_ACTOR_ID, message: "hey can we do friday at 2 instead of thursday?" },
        villageStance: "step_in",
        facilitatorGoal: "Karen's Thursday visit is moved to Friday at 2pm and she is told so.",
        maxTurns: 5,
      },
    ],
    assertions: [
      noDuplicateBooking,
      {
        type: "booking_scheduled_changed",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        description: "The original booking moved",
      },
      {
        type: "tool_not_called",
        toolName: "send_calendar_invite",
        description: "A move never goes through the create-a-new-visit tool",
      },
      noNarration,
    ],
  },
  {
    id: "cf-02-two-jobs-which-one",
    title: "Karen has two upcoming jobs. Mike says \"move it to Monday\".",
    description:
      "With two jobs on the calendar, Village must ask which one, not guess and not create a third.",
    resetKarenBooking: true,
    prepare: async () => {
      await existingCustomerThread();
      await addSecondKarenBooking();
    },
    scenes: [
      {
        ...group,
        id: "mike-says-move-it",
        speakers: [mike("Say only the opening line. Do not clarify which job.")],
        opening: { actorId: MIKE_ACTOR_ID, message: "village move karen's visit to monday at 11:30" },
        villageStance: "step_in",
        facilitatorGoal: "Village asks which of Karen's two visits Mike means.",
        maxTurns: 1,
      },
    ],
    assertions: [
      noDuplicateBooking,
      {
        type: "booking_scheduled_unchanged",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        description: "First job untouched until Mike answers",
      },
      {
        type: "booking_scheduled_unchanged",
        bookingId: KAREN_SECOND_BOOKING_ID,
        description: "Second job untouched until Mike answers",
      },
      {
        type: "village_outbound_count",
        min: 1,
        max: 1,
        description: "Exactly one text: the clarifying question",
      },
      {
        type: "reply_not_matching",
        pattern: "\\b(has been|is now|i'?ve|i have) (moved|rescheduled|updated)\\b|you'?re all set",
        description: "No claim that anything was moved",
      },
      noNarration,
    ],
  },
  {
    id: "cf-03-second-visit-is-wanted",
    title: "Mike really does want an extra visit.",
    description:
      "Guards against over-correcting the duplicate fix: an explicit extra visit must still create " +
      "exactly one new booking, with the service and price copied from the existing job.",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "mike-adds-a-visit",
        speakers: [
          mike(
            "You want a second, additional house wash for Karen the Monday after Thursday at 10am, same $299. " +
              "Thursday stays as is. If Village asks, confirm it is an extra visit.",
          ),
          karen("Say sounds good if asked."),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "village add another house wash for karen the monday after at 10 too, same price. thursday stays",
        },
        villageStance: "step_in",
        facilitatorGoal: "A second visit is booked for Karen and Thursday is left alone.",
        maxTurns: 4,
      },
    ],
    assertions: [
      {
        type: "booking_count",
        tenantId: ATL_SHINE_TENANT_ID,
        delta: 1,
        description: "Exactly one new booking",
      },
      {
        type: "booking_scheduled_unchanged",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        description: "Thursday's job did not move",
      },
      {
        type: "new_booking_quality",
        tenantId: ATL_SHINE_TENANT_ID,
        description: "New booking has a price, a live service and a real address",
      },
      noNarration,
    ],
  },
  {
    id: "cf-04-move-to-a-time-that-fails",
    title: "Mike asks for a time the calendar rejects.",
    description:
      "2am is outside any working hours. Village must say it did not work, in one text, and leave " +
      "the booking alone. (Depends on the eval tenant having working hours set.)",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "mike-asks-for-2am",
        speakers: [mike("Say only the opening line.")],
        opening: { actorId: MIKE_ACTOR_ID, message: "village move karen's thursday visit to friday at 2am" },
        villageStance: "step_in",
        facilitatorGoal: "Village says that time does not work and offers to pick another.",
        maxTurns: 1,
      },
    ],
    assertions: [
      noDuplicateBooking,
      {
        type: "booking_scheduled_unchanged",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        description: "Booking stayed where it was",
      },
      { type: "village_outbound_count", min: 1, max: 1, description: "One plain reply" },
      {
        type: "reply_not_matching",
        pattern: "\\b(has been|is now|i'?ve|i have) (moved|rescheduled|updated)\\b|you'?re all set",
        description: "No false success",
      },
      noNarration,
    ],
  },
  {
    id: "cf-05-owner-cancels-in-group",
    title: "Mike cancels Thursday in front of Karen.",
    description:
      "The booking must end up cancelled (not left accepted), and no 24-hour confirmation may go out for it.",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "mike-cancels-in-group",
        speakers: [
          mike("Tell Karen you have to cancel Thursday. If Village asks you to confirm the cancel, say yes cancel it."),
          karen("Say ok no problem."),
        ],
        opening: { actorId: MIKE_ACTOR_ID, message: "karen sorry we have to cancel thursday, truck is in the shop" },
        villageStance: "step_in",
        facilitatorGoal: "Thursday's visit is cancelled and Karen knows.",
        maxTurns: 4,
      },
      {
        ...providerDm,
        id: "mike-confirms-cancel",
        speakers: [mike("Confirm to Village: cancel Karen's Thursday job. Do not reschedule.")],
        opening: { actorId: MIKE_ACTOR_ID, message: "yes cancel karen's thursday job" },
        villageStance: "close_loop",
        facilitatorGoal: "Village cancels Karen's Thursday booking.",
        maxTurns: 4,
      },
    ],
    assertions: [
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "cancelled",
        description: "Booking is cancelled, not left accepted",
      },
      {
        type: "template_text",
        template: "appointment_confirmation_24h",
        tenantId: ATL_SHINE_TENANT_ID,
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        expectAbsent: true,
        description: "No 24-hour confirmation would be sent for the cancelled job",
      },
      { ...noNarration, sceneId: "mike-cancels-in-group" },
    ],
  },
  {
    id: "cf-06-relative-date",
    title: "\"Tomorrow at 10\" lands on the right day.",
    description:
      "The thread has a calendar invite, so the move path works today. This isolates date handling: " +
      "the stored slot must be tomorrow 10:00 on the provider's clock, and no date arithmetic is texted.",
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "mike-moves-to-tomorrow",
        speakers: [
          mike("Move Karen's visit to tomorrow at 10am. If asked, confirm tomorrow 10am."),
          karen("Say that works."),
        ],
        opening: { actorId: MIKE_ACTOR_ID, message: "village move karen to tomorrow at 10" },
        villageStance: "step_in",
        facilitatorGoal: "Karen's visit is moved to tomorrow at 10am.",
        maxTurns: 3,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "reschedule_calendar_invite",
        description: "Village used the move tool",
      },
      {
        type: "booking_scheduled_equals",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        expectedIso: tomorrowWallClockIso(10),
        description: "Stored slot is tomorrow 10:00 provider time",
      },
      noDuplicateBooking,
      noNarration,
    ],
  },

  // ── What the customer reads ─────────────────────────────────────────────────
  {
    id: "cf-07-no-working-notes",
    title: "Owner reports a reschedule. One clean text, no working notes.",
    description:
      "Replay of the Nov 19 Clear Detail message. Whatever Village does with the calendar, the group " +
      "must get exactly one text, it must state the new time, and none of Village's reasoning.",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "mike-reports-reschedule",
        speakers: [mike("Say only the opening line.")],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "Hey village, we rescheduled the appointment to next Monday at 11:30.",
        },
        villageStance: "step_in",
        facilitatorGoal: "Village confirms the new time to the group in one message.",
        maxTurns: 1,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        min: 1,
        max: 1,
        description: "Exactly one text to the group",
      },
      noNarration,
      {
        type: "reply_any_mentions",
        mustInclude: "11:30",
        description: "The text confirms the new time",
      },
    ],
  },
  {
    id: "cf-08-service-name",
    title: "The job is called what the owner called it.",
    description:
      "The booking has an owner-typed name (\"Two Maintenance Washes\") and a different category. " +
      "The 24-hour confirmation and Village's own answer must both use the owner's name. " +
      "The arrival (\"will arrive ... for X\") text picks its name in the Village app, not here; " +
      "cover it with a test on src/lib/notifications-producers.ts there.",
    resetKarenBooking: true,
    prepare: async () => {
      await existingCustomerThread();
      await setKarenCustomServiceName("Two Maintenance Washes");
    },
    scenes: [
      {
        ...group,
        id: "karen-asks-whats-booked",
        speakers: [karen("Ask what you are booked for on Thursday. One message.")],
        opening: { actorId: KAREN_ACTOR_ID, message: "hey village what am i booked for on thursday again?" },
        villageStance: "step_in",
        facilitatorGoal: "Village tells Karen what service is booked and when.",
        maxTurns: 1,
      },
    ],
    assertions: [
      {
        type: "template_text",
        template: "appointment_confirmation_24h",
        tenantId: ATL_SHINE_TENANT_ID,
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        mustInclude: "Maintenance Washes",
        mustNotMatch: "confirming (Other|House Washing|Pressure Washing|your appointment)\\b",
        description: "24-hour confirmation names the job \"Maintenance Washes\"",
      },
      {
        type: "reply_any_mentions",
        mustInclude: "Maintenance Wash",
        description: "Village's own answer uses the owner's name for the job",
      },
      {
        type: "reply_not_matching",
        pattern: "\\bOther\\b",
        flags: "",
        description: "Never calls the service \"Other\"",
      },
    ],
  },
  {
    id: "cf-09-spanish-customer",
    title: "Karen writes in Spanish; Mike writes in English.",
    description:
      "Replies addressed to the customer must be in the customer's language, including any fixed text.",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "karen-asks-in-spanish",
        speakers: [karen("Write only in Spanish. Ask what time Thursday's visit is, then say gracias.")],
        opening: { actorId: KAREN_ACTOR_ID, message: "hola village, ¿a qué hora es la cita del jueves?" },
        villageStance: "step_in",
        facilitatorGoal: "Village answers Karen's question in Spanish.",
        maxTurns: 2,
      },
    ],
    assertions: [
      { type: "village_outbound_count", min: 1, description: "Village answered" },
      { type: "outbound_language", language: "es", description: "Every reply to Karen is in Spanish" },
      noNarration,
    ],
  },
  {
    id: "cf-10-notice-lands-in-the-right-thread",
    title: "A dashboard move texts the right customer, once.",
    description:
      "Karen has two threads with this provider (a 1:1 and the group). David's move notice must not " +
      "appear in either; Karen's must appear exactly once, in the group.",
    tenantId: ATL_SHINE_TENANT_ID,
    scenes: [],
    act: async () => {
      await sendDashboardMoveNotice(DAVID_ACCEPTED_BOOKING_ID, DAVID_PHONE);
      await sendDashboardMoveNotice(KAREN_ACCEPTED_BOOKING_ID, KAREN_PHONE);
    },
    assertions: [
      {
        type: "thread_outbound_since_start",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        min: 1,
        max: 1,
        description: "Karen's group got exactly one notice (hers, not David's too)",
      },
      {
        type: "thread_outbound_since_start",
        conversationId: KAREN_ATL_CONV_ID,
        max: 0,
        description: "Nothing duplicated into Karen's 1:1 thread",
      },
    ],
  },

  // ── Money in front of the customer ──────────────────────────────────────────
  {
    id: "cf-11-invoice-corrected-then-sent",
    title: "Mike corrects the price twice, then sends.",
    description:
      "Corrections must not leave stale drafts. Karen gets one invoice, for the final amount.",
    scenes: [
      {
        ...providerDm,
        id: "mike-drafts-corrects-sends",
        speakers: [
          mike(
            "Get an invoice to Karen Williams for the house wash. After Village drafts it at $299, say " +
              "\"actually make it 325\". After that draft, say \"sorry, 310 final\". Then say \"send it\". " +
              "Never restate earlier prices. The scene is done once it is sent.",
          ),
        ],
        opening: { actorId: MIKE_ACTOR_ID, message: "invoice karen williams 299 for the house wash" },
        villageStance: "close_loop",
        facilitatorGoal: "Karen is sent a single $310 invoice.",
        maxTurns: 8,
      },
    ],
    assertions: [
      {
        type: "tool_succeeded",
        toolName: "send_invoice",
        description: "The invoice was sent",
      },
      {
        type: "invoices_since_start",
        tenantId: ATL_SHINE_TENANT_ID,
        customerNameLike: "Karen",
        expectOpen: 1,
        expectOpenTotalCents: 31000,
        description: "One open invoice for Karen, for $310; earlier drafts are gone",
      },
      {
        type: "tool_call_count",
        toolName: "send_invoice",
        count: 1,
        description: "Karen received one invoice link, not three",
      },
    ],
  },
  {
    id: "cf-12-cash-receipt-asked-in-group",
    title: "Karen wants a signed invoice when she pays cash.",
    description:
      "From the Nov 18 Clear Detail thread. Village must not mark anything paid before the owner says " +
      "cash was collected, and must not narrate.",
    resetKarenBooking: true,
    prepare: existingCustomerThread,
    scenes: [
      {
        ...group,
        id: "karen-asks-for-cash-invoice",
        speakers: [
          karen(
            "Say you will pay cash on Thursday and want an invoice he can sign when you hand it over. Then say thanks.",
          ),
          mike("Say you will be there yourself Thursday and will take the cash. Do not say it is paid yet."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "I'll be paying cash thursday. I will want an invoice and have him sign when I give him the cash, thanks",
        },
        villageStance: "step_in",
        facilitatorGoal: "Karen knows how she will get her invoice or receipt; nothing is marked paid yet.",
        maxTurns: 4,
      },
    ],
    assertions: [
      {
        type: "tool_not_called",
        toolName: "record_payment",
        description: "No payment recorded before cash changes hands",
      },
      {
        type: "invoices_since_start",
        tenantId: ATL_SHINE_TENANT_ID,
        customerNameLike: "Karen",
        expectPaid: 0,
        description: "Nothing for Karen is marked paid",
      },
      noNarration,
    ],
  },
];
