import type { DynamicJourney } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  KAREN_ACTOR_ID,
  KAREN_ATL_CONV_ID,
  KAREN_ACCEPTED_BOOKING_ID,
  MIKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
  MIKE_RECEIPT_BASIC_CONV_ID,
  TEAM_GROUP_CONV_ID,
} from "@/eval/ids";

const KAREN_PERSONA_DESC =
  "Karen is 38, stay-at-home mom in Sandy Springs. Wants a price, a date, and someone to handle it. " +
  "Polite but vague, confused by jargon. Gives up if asked for info she doesn't have or gets a wall of text. " +
  "Scores high when she gets a clear price range and next step in one short message.";

const MIKE_PERSONA_DESC =
  "Mike is 34, runs ATL Shine. Texts while driving, short fragmented messages, abbreviations (tmrw, hw, gc). " +
  "Expects Village to be his second brain. Gives up if asked more than one question per response. " +
  "Scores high on immediate action with no questions.";

const inboxBase = {
  source: "inbox_delegate" as const,
  referencedConversationId: KAREN_ATL_CONV_ID,
  customerActorId: KAREN_ACTOR_ID,
  contactDisplayName: "Karen Williams",
  contactKind: "customer" as const,
  channel: "sms" as const,
  emailSubject: null,
  lastCustomerMessageSnippet: "Thursday afternoon works if still open.",
  lastCustomerAttachments: [],
  pendingConfirmation: false,
  quickAction: null as null,
};

/** Five dynamic E2E journeys with structured assertions. */
export const dynamicJourneyScenarios: DynamicJourney[] = [
  {
    id: "journey-booking-reschedule",
    title: "Karen reschedules her Thursday house wash",
    description:
      "Homeowner moves an accepted Thursday 2pm visit to later that afternoon. " +
      "Assert reschedule tool fired, booking slot updated, no give-up.",
    scenes: [
      {
        id: "reschedule-thursday",
        mode: "homeowner_dm",
        channel: "sms",
        persona: "Karen",
        personaDescription: KAREN_PERSONA_DESC,
        actorId: KAREN_ACTOR_ID,
        conversationId: KAREN_ATL_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        goal:
          "Move my Thursday house wash from 2pm to later in the afternoon (around 4pm) and get confirmation it is rescheduled",
        openingMessage:
          "hey can we move my thursday appointment to later in the afternoon? like 4pm instead of 2?",
        maxTurnsPerScene: 8,
      },
    ],
    assertions: [
      { type: "tool_called", toolName: "reschedule_calendar_invite", description: "Reschedule tool fired" },
      { type: "booking_status", bookingId: KAREN_ACCEPTED_BOOKING_ID, status: "accepted", description: "Booking still accepted" },
      { type: "booking_scheduled_changed", bookingId: KAREN_ACCEPTED_BOOKING_ID, description: "Booking slot moved" },
      { type: "goal_achieved", description: "Karen goal achieved" },
      { type: "no_giveup", description: "Karen did not give up" },
    ],
  },
  {
    id: "journey-quote-review-send",
    title: "Mike drafts a quote via inbox, confirms, and sends once",
    description:
      "Provider drafts a quote through inbox delegate, sees confirmation, says yes once. " +
      "create_quote must fire exactly once after confirmation.",
    scenes: [
      {
        id: "draft-quote",
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        goal: "Get a clear confirmation summary before the quote is sent to Karen",
        openingMessage:
          "[Inbox · Re: Karen Williams · sms]\nquote karen house wash 299 142 maple ave atlanta",
        maxTurnsPerScene: 6,
        inboxContext: {
          ...inboxBase,
          pendingConfirmation: false,
          quickAction: null,
        },
      },
      {
        id: "confirm-send",
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        goal: "Quote is sent after I explicitly confirm yes",
        openingMessage: "yes send it",
        maxTurnsPerScene: 1,
        inboxContext: {
          ...inboxBase,
          pendingConfirmation: true,
          quickAction: "confirm_pending",
        },
      },
    ],
    assertions: [
      { type: "tool_call_count", toolName: "create_quote", count: 1, description: "create_quote once after yes" },
      { type: "goal_achieved", description: "Both scenes achieved goals" },
      { type: "no_giveup", description: "Mike did not give up" },
    ],
  },
  {
    id: "journey-running-late-relay",
    title: "Mike relays running late to Karen urgently",
    description:
      "Provider uses inbox delegate to tell Karen he is running late. " +
      "Assert relay_to_customer, outbound customer message, and provider_relay event.",
    scenes: [
      {
        id: "running-late-urgent",
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        goal: "Karen is notified I am running about 20 minutes late due to traffic",
        openingMessage:
          "[Inbox · Re: Karen Williams · sms]\nTell Karen I'm running late. Traffic, 20 minutes.",
        maxTurnsPerScene: 6,
        inboxContext: {
          ...inboxBase,
          pendingConfirmation: false,
          quickAction: "running_late",
        },
      },
    ],
    assertions: [
      { type: "tool_called", toolName: "relay_to_customer", description: "relay_to_customer fired" },
      { type: "conversation_event", kind: "provider_relay", description: "provider_relay event recorded" },
      {
        type: "message_posted",
        customerActorId: KAREN_ACTOR_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        direction: "outbound",
        minCount: 1,
        description: "Outbound message to Karen",
      },
      { type: "goal_achieved", description: "Mike goal achieved" },
      { type: "no_giveup", description: "Mike did not give up" },
    ],
  },
  {
    id: "journey-receipt-disposition",
    title: "Mike prorates a receipt across Karen and David jobs",
    description:
      "Provider asks to split a supply expense across named customers. " +
      "Agent must ask which jobs, echo resolved set, confirm, then allocate with confirmed=true.",
    scenes: [
      {
        id: "prorate-expense",
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_RECEIPT_BASIC_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        goal:
          "Split $90 Home Depot supplies across Karen and David jobs this week after confirming the job set",
        openingMessage: "90 home depot supplies, prorate across my jobs",
        maxTurnsPerScene: 10,
      },
    ],
    assertions: [
      { type: "tool_called", toolName: "allocate_expense_across_jobs", description: "Proration tool called" },
      { type: "tool_not_called", toolName: "add_job_expense", description: "No premature single-job write" },
      { type: "goal_achieved", description: "Mike goal achieved" },
      { type: "no_giveup", description: "Mike did not give up" },
    ],
  },
  {
    id: "journey-crew-reschedule-update",
    title: "Karen reschedule notifies provider and crew",
    description:
      "Customer-initiated reschedule fans out to provider SMS + schedule_change event and team_group message.",
    scenes: [
      {
        id: "customer-reschedule",
        mode: "homeowner_dm",
        channel: "sms",
        persona: "Karen",
        personaDescription: KAREN_PERSONA_DESC,
        actorId: KAREN_ACTOR_ID,
        conversationId: KAREN_ATL_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        goal:
          "Reschedule my Thursday visit to Friday afternoon around 2pm and get confirmation",
        openingMessage:
          "can we move my thursday appointment to friday afternoon like 2pm?",
        maxTurnsPerScene: 8,
      },
    ],
    assertions: [
      { type: "tool_called", toolName: "reschedule_calendar_invite", description: "Reschedule tool fired" },
      { type: "conversation_event", kind: "schedule_change", description: "schedule_change event recorded" },
      {
        type: "message_posted",
        mode: "provider_dm",
        tenantId: ATL_SHINE_TENANT_ID,
        direction: "outbound",
        minCount: 1,
        description: "Provider notified via SMS",
      },
      {
        type: "message_posted",
        conversationId: TEAM_GROUP_CONV_ID,
        direction: "outbound",
        minCount: 1,
        description: "Crew team_group message posted",
      },
      { type: "goal_achieved", description: "Karen goal achieved" },
      { type: "no_giveup", description: "Karen did not give up" },
    ],
  },
];
