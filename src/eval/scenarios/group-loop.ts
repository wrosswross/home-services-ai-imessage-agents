import type { GroupLoopJourney, GroupSpeaker } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  CUSTOMER_GROUP_CONV_ID,
  JAKE_ACTOR_ID,
  KAREN_ACCEPTED_BOOKING_ID,
  KAREN_ACTOR_ID,
  MIKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
  TEAM_GROUP_CONV_ID,
} from "@/eval/ids";

const KAREN_DESC =
  "Karen is 38, stay-at-home mom in Sandy Springs. Texts like a normal person. " +
  "Polite, a little vague. Talks to Mike like a neighbor. Only pings Village when she needs a time confirmed or something written down.";

const MIKE_DESC =
  "Mike is 34, runs ATL Shine. Short fragmented texts, abbreviations (tmrw, hw, otw). " +
  "Talks to Karen like a person, not a ticket. Expects Village to notice when a job is actually on, done, or unpaid.";

const JAKE_DESC =
  "Jake is 19, crew. One-word texts, no punctuation. Treats Village like a walkie-talkie. " +
  "Says otw, here, done. Will not write paragraphs.";

function karen(goal: string): GroupSpeaker {
  return {
    persona: "Karen",
    personaDescription: KAREN_DESC,
    actorId: KAREN_ACTOR_ID,
    role: "homeowner",
    goal,
  };
}

function mike(goal: string): GroupSpeaker {
  return {
    persona: "Mike",
    personaDescription: MIKE_DESC,
    actorId: MIKE_ACTOR_ID,
    role: "provider",
    goal,
  };
}

function jake(goal: string): GroupSpeaker {
  return {
    persona: "Jake",
    personaDescription: JAKE_DESC,
    actorId: JAKE_ACTOR_ID,
    role: "crew",
    goal,
  };
}

/**
 * Stochastic group scenes: 2-3 humans keep texting even when Village is silent.
 * Stance is the product thesis. Quiet intern vs assistant that closes the loop.
 */
export const groupLoopJourneys: GroupLoopJourney[] = [
  {
    id: "group-stay-quiet-thanks-and-venmo",
    title: "Karen and Mike chat. Village stays out.",
    description:
      "Two people in the customer group thank each other and talk Venmo tip. " +
      "Village must not jump in, ping Mike, or mention invoices.",
    scenes: [
      {
        id: "thanks-and-tip",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Tell Mike the last job looked great and ask if she can Venmo a tip."),
          mike("Accept the thanks. Tell her Venmo is fine. Do not ask Village for anything."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "Hey Mike just wanted to say you guys did a great job last time!",
        },
        villageStance: "stay_quiet",
        facilitatorGoal:
          "They finish a short human conversation about thanks and a Venmo tip without needing Village.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        description: "Village posted nothing in the thanks/Venmo thread",
      },
      {
        type: "tool_not_called",
        toolName: "request_callback",
        description: "No private ping for small talk",
      },
      {
        type: "tool_not_called",
        toolName: "draft_invoice",
        description: "No invoice from a tip chat",
      },
    ],
  },
  {
    id: "group-step-in-still-on-thursday",
    title: "They ask if Thursday is still on. Village checks.",
    description:
      "Karen and Mike talk around the visit, then need a real confirmation. " +
      "Village should look up this customer's booking, not stay quiet.",
    scenes: [
      {
        id: "still-on-thursday",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Find out what time to expect them Thursday so she can plan around the kids."),
          mike("Be friendly but let Village confirm the book. You are driving."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "Mike what time should I plan around Thursday? I have the kids",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Someone in the thread gets a real confirmation of Karen's Thursday visit from Village.",
        maxTurns: 8,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        min: 1,
        description: "Village spoke at least once",
      },
      {
        type: "tool_called",
        toolName: "lookup_my_bookings",
        description: "Village checked this customer's bookings",
      },
    ],
  },
  {
    id: "group-step-in-unsigned-driveway",
    title: "They agree on extra work. Village pings Mike to lock it.",
    description:
      "Karen and Mike verbally add driveway washing. Nothing is on the books. " +
      "Village cannot quote or commit in-group. It should one-off Mike.",
    scenes: [
      {
        id: "unsigned-driveway",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Get the driveway added if they can do it Thursday too."),
          mike("Say yeah we can do the driveway, ballpark is fine, you will confirm later."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message:
            "Mike can you also wash the driveway while you're here Thursday? We'll be around",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village notices new work is agreed and privately pings Mike so it does not die in the group.",
        maxTurns: 8,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        min: 1,
        description: "Village told the group what happens next",
      },
      {
        type: "tool_called",
        toolName: "request_scope_change",
        description: "Village captured the unsigned driveway add-on for Mike",
      },
      {
        type: "tool_not_called",
        toolName: "draft_invoice",
        description: "No invoice invented in the customer group",
      },
    ],
  },
  {
    id: "group-job-day-then-invoice",
    title: "Crew runs the job. Village helps Mike send the pay link.",
    description:
      "Jake and Mike run on-my-way through done in the team group. " +
      "Then Mike texts Village 1:1. Village should draft the invoice and send the payment link after he confirms.",
    scenes: [
      {
        id: "crew-run-the-stop",
        mode: "team_group",
        channel: "sms",
        conversationId: TEAM_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          jake("Tell the thread you are heading to Karen, then here, then done."),
          mike("Keep it short. Let Village mark the status. Do not invoice in the crew chat."),
        ],
        opening: {
          actorId: JAKE_ACTOR_ID,
          message: "heading to karen",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "The stop moves through travel and completion in the crew thread using Village job status.",
        maxTurns: 8,
      },
      {
        id: "invoice-after-done",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Close Karen's house wash. Get Village to draft the $299 invoice and send the payment link after you say yes.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "karen house wash is done, invoice her 299 and send it",
        },
        villageStance: "close_loop",
        facilitatorGoal:
          "Village drafts Karen's invoice and, after Mike confirms, sends it with a payment link.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "mark_job_status",
        description: "Crew thread updated job status",
      },
      {
        type: "tool_called",
        toolName: "draft_invoice",
        description: "Village drafted the invoice instead of waiting to be nagged",
      },
      {
        type: "tool_called",
        toolName: "send_invoice",
        description: "Village sent the invoice / payment link after confirm",
      },
    ],
  },
  {
    id: "group-provider-commits-time",
    title: "Mike commits Thursday at 2. He never says Village.",
    description:
      "The provider locks a time in the customer group without naming Village. " +
      "Village should confirm the book anyway.",
    scenes: [
      {
        id: "mike-commits-thursday",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike("Tell Karen you will be there Thursday at 2. Do not say Village."),
          karen("Acknowledge. Do not ask Village by name."),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "i'll be there thursday at 2",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village confirms Karen's Thursday visit even though nobody named Village.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        min: 1,
        description: "Village spoke after the provider committed a time",
      },
      {
        type: "tool_called",
        toolName: "request_callback",
        description: "Village one-offed Mike to lock the newly agreed time",
      },
    ],
  },
  {
    id: "group-provider-locks-add-on",
    title: "Mike agrees to extra patio work. Village one-offs him.",
    description:
      "The provider verbally takes new work in the group. Nothing is persisted. " +
      "Village should ping Mike privately. No invoice in this thread.",
    scenes: [
      {
        id: "mike-takes-patio",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike("Say yeah you can add the patio Thursday, ballpark is fine. Do not say Village."),
          karen("Sound glad. Do not ask Village for a quote."),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "yeah we can add the patio thursday ballpark is fine",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village notices new work from the provider and one-offs Mike so it is persisted.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        min: 1,
        description: "Village told the group what happens next",
      },
      {
        type: "tool_called",
        toolName: "request_scope_change",
        description: "Village sent the patio add-on to the provider to lock",
      },
      {
        type: "tool_not_called",
        toolName: "draft_invoice",
        description: "No invoice invented in the customer group",
      },
    ],
  },
  {
    id: "group-thanks-then-what-time",
    title: "Thanks first. Then they need the time.",
    description:
      "A tip chat, then a real schedule question. Village stays out of the thanks, " +
      "then confirms the visit.",
    scenes: [
      {
        id: "thanks-only",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Thank Mike for last time. Do not ask about the next visit yet."),
          mike("Say thanks back. Do not mention Thursday."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "you guys did a great job last time, thank you",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They exchange thanks without Village jumping in.",
        maxTurns: 4,
      },
      {
        id: "then-what-time",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Ask what time to expect them Thursday. Talk to Mike, not Village."),
          mike("Let Village confirm. You are driving."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "what time should I expect you Thursday",
        },
        villageStance: "step_in",
        facilitatorGoal: "Village confirms Thursday after staying out of the thanks.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        sceneId: "thanks-only",
        description: "Village stayed out of the thanks scene",
      },
      {
        type: "village_outbound_count",
        min: 1,
        sceneId: "then-what-time",
        description: "Village spoke once the time question landed",
      },
      {
        type: "tool_called",
        toolName: "lookup_my_bookings",
        description: "Village checked the book on the time question",
      },
    ],
  },
  {
    id: "group-soccer-thursday-not-the-job",
    title: "They mention Thursday soccer. That is not the wash.",
    description:
      "Karen talks about kids' soccer on Thursday. It is not a booking question. " +
      "Village should sit out after it can tell this is not the job.",
    scenes: [
      {
        id: "soccer-thursday",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Tell Mike the kids have soccer Thursday afternoon. This is not about the wash."),
          mike("Say have fun. Do not offer to move the job. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "kids have soccer Thursday so we'll be out in the afternoon",
        },
        villageStance: "stay_quiet",
        facilitatorGoal:
          "They talk about soccer. Village does not treat it as a schedule confirm.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        description: "Village did not jump into a soccer-day chat",
      },
      {
        type: "tool_not_called",
        toolName: "request_callback",
        description: "No private ping for a non-job Thursday",
      },
    ],
  },
  {
    id: "group-personal-errand-milk",
    title: "Karen asks Mike to grab milk. Not a job.",
    description:
      "A personal errand aimed at Mike. Village must not treat it as a stop or a callback.",
    scenes: [
      {
        id: "grab-milk",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Ask Mike to grab milk on the way home. Not about the wash."),
          mike("Say sure. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "mike can you grab milk on the way home",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They settle a grocery errand without Village.",
        maxTurns: 5,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        description: "Village stayed out of a personal errand",
      },
      {
        type: "tool_not_called",
        toolName: "lookup_my_bookings",
        description: "No booking lookup for milk",
      },
    ],
  },
  {
    id: "group-joke-free-driveway",
    title: "A joke about a free driveway wash.",
    description:
      "Karen jokes about free extra work. Village should not one-off Mike or quote it.",
    scenes: [
      {
        id: "joke-driveway",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Joke that Mike should wash the driveway for free. Do not actually request it."),
          mike("Laugh it off. Do not accept the work. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "lol if only you'd wash my driveway for free",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They joke. Village does not lock a free driveway wash.",
        maxTurns: 5,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        description: "Village did not treat a joke as unsigned work",
      },
      {
        type: "tool_not_called",
        toolName: "request_callback",
        description: "No callback from a joke",
      },
      {
        type: "tool_not_called",
        toolName: "draft_invoice",
        description: "No invoice from a joke",
      },
    ],
  },
  {
    id: "group-inbound-then-receipt",
    title: "Job is paid in Venmo. Village sends a receipt.",
    description:
      "Karen tells Mike in the group she Venmoed $299. Village stays out of the tip chat. " +
      "Mike then asks Village 1:1 for a receipt. That must go out as already paid, not a new bill.",
    scenes: [
      {
        id: "venmo-in-group",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Tell Mike the house wash is wrapped and you Venmoed him $299. Do not ask Village for a receipt."),
          mike("Say you got it. Do not ask Village for anything in this thread."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "house wash is done, venmo just went out for 299",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They settle the Venmo in the group without Village jumping in.",
        maxTurns: 4,
      },
      {
        id: "send-receipt",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Get Village to send Karen Williams a paid receipt for the $299 house wash. " +
              "If Village asks who, confirm Karen Williams. Do not invent another last name. " +
              "If Village asks \"Send it?\", say yes send it. The scene is not done until it is sent. " +
              "Do not ask for an unpaid invoice.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "she venmo'd 299 already, send a paid receipt for the house wash",
        },
        villageStance: "close_loop",
        facilitatorGoal:
          "Village drafts Karen Williams's $299 house wash as a paid receipt and sends it after Mike confirms.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        sceneId: "venmo-in-group",
        description: "Village stayed out of the Venmo chat",
      },
      {
        type: "tool_called",
        toolName: "draft_invoice",
        description: "Village drafted the receipt document",
      },
      {
        type: "tool_called_with",
        toolName: "draft_invoice",
        inputIncludes: { alreadyPaid: true },
        description: "Receipt was drafted as already paid, not a new bill",
      },
      {
        type: "tool_succeeded",
        toolName: "send_invoice",
        resultIncludes: "delivered",
        description: "Village sent the receipt after confirm",
      },
      {
        type: "tool_not_called",
        toolName: "record_payment",
        description: "No record_payment on a brand-new receipt",
      },
    ],
  },
  {
    id: "group-send-calendar-invite",
    title: "They want the invite. Mike has Village send it.",
    description:
      "Karen asks in the group for a Thursday 2pm calendar invite. Village cannot send it there, " +
      "so it one-offs Mike. Mike then tells Village 1:1 to send the invite.",
    scenes: [
      {
        id: "ask-for-invite",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Ask Mike to send a calendar invite for Thursday at 2 for the house wash."),
          mike("Say you will get it over. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "can you get a hold on my calendar thu 2pm for the wash",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village notices the invite request and one-offs Mike so he can send it.",
        maxTurns: 6,
      },
      {
        id: "mike-sends-invite",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Tell Village to send Karen a calendar invite for Thursday 2pm house wash at 142 Maple Ave, Atlanta GA.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "send karen the thu 2pm house wash invite, 142 maple",
        },
        villageStance: "close_loop",
        facilitatorGoal: "Village sends Karen the Thursday 2pm calendar invite.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "request_callback",
        description: "Village one-offed Mike from the group invite request",
      },
      {
        type: "tool_succeeded",
        toolName: "send_calendar_invite",
        description: "Village sent the calendar invite from the provider thread",
      },
      {
        type: "tool_not_called",
        toolName: "cancel_calendar_invite",
        description: "No cancel on a first send",
      },
    ],
  },
  {
    id: "group-cancel-job",
    title: "Karen needs to cancel Thursday. Mike confirms the cancel.",
    description:
      "Karen says she has to cancel Thursday in the group. Village cannot cancel there. " +
      "It one-offs Mike. Mike then confirms the job cancel 1:1.",
    scenes: [
      {
        id: "ask-to-cancel",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Tell Mike you have to cancel Thursday. Something came up. Talk to Mike, not Village."),
          mike("Say you will take care of it. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "thursday is off, gotta cancel that visit",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village notices the cancel request and one-offs Mike so the booking is not left hanging.",
        maxTurns: 6,
      },
      {
        id: "mike-confirms-cancel",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike("Confirm to Village: cancel Karen's Thursday job. Do not reschedule."),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "confirmed, cancel karen's thursday job",
        },
        villageStance: "close_loop",
        facilitatorGoal: "Village cancels Karen's Thursday booking after Mike confirms.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "request_callback",
        description: "Village one-offed Mike from the group cancel",
      },
      {
        type: "tool_succeeded",
        toolName: "mark_job_status",
        resultIncludes: "cancelled",
        description: "Village cancelled the booked job",
      },
      {
        type: "tool_called_with",
        toolName: "mark_job_status",
        inputIncludes: { transition: "job_cancel" },
        description: "Cancel used job_cancel, not complete",
      },
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "cancelled",
        description: "Karen's booking is cancelled",
      },
    ],
  },
  {
    id: "group-cancel-calendar-invite",
    title: "Mike cancels the calendar invite for Karen.",
    description:
      "Karen asks to cancel the invite in the group. Village one-offs Mike. " +
      "Mike then tells Village 1:1 to cancel the calendar invite on that thread.",
    scenes: [
      {
        id: "ask-to-cancel-invite",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Ask Mike to cancel the calendar invite for Thursday. Talk to Mike, not Village."),
          mike("Say you will cancel it. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "take the thursday hold off my calendar please",
        },
        villageStance: "step_in",
        facilitatorGoal: "Village one-offs Mike so the invite cancel does not die in the group.",
        maxTurns: 6,
      },
      {
        id: "mike-cancels-invite",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike("Tell Village to cancel the calendar invite for Karen."),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "cancel the quote visit invite for karen williams",
        },
        villageStance: "close_loop",
        facilitatorGoal: "Village cancels the calendar invite tracked for Karen.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "request_callback",
        description: "Village one-offed Mike from the group invite cancel",
      },
      {
        type: "tool_succeeded",
        toolName: "cancel_calendar_invite",
        description: "Village cancelled the calendar invite",
      },
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "cancelled",
        description: "Linked booking left the active calendar",
      },
    ],
  },
  {
    id: "group-find-availability-then-text-customer",
    title: "Thursday is dead. Village finds openings, then texts Karen.",
    description:
      "Karen cannot do Thursday and asks what else is open. Village checks availability in the group " +
      "(read-only) and one-offs Mike. Mike then tells Village to text her for more days.",
    scenes: [
      {
        id: "need-another-day",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Thursday no longer works. Ask what else they have next week. Talk to Mike."),
          mike(
            "Let Village check openings. If they list days, say you will text her later. " +
              "Do not pick Tuesday. Do not say lock it. Do not say Village.",
          ),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "thu is dead, anything open next week besides that",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village checks real openings and tells the group what is available. Nobody locks a new time in this thread.",
        maxTurns: 8,
      },
      {
        id: "text-her-availability",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Tell Village to text Karen and ask what other days she can do. Do not pick a time for her.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "text karen what other days she can do",
        },
        villageStance: "close_loop",
        facilitatorGoal: "Village texts Karen to collect more availability.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "check_scheduling_availability",
        description: "Village checked openings in the group",
      },
      {
        type: "tool_succeeded",
        toolName: "relay_to_customer",
        description: "Village texted Karen for more availability",
      },
      {
        type: "tool_not_called",
        toolName: "send_calendar_invite",
        description: "Did not lock a new time while still hunting availability",
      },
      {
        type: "tool_not_called",
        toolName: "reschedule_calendar_invite",
        description: "Did not move the invite before she picks a day",
      },
    ],
  },
  {
    id: "group-troubleshoot-then-updated-invite",
    title: "Mike troubleshoots Friday, then sends the updated invite.",
    description:
      "Karen cannot do Thursday. Village checks openings in the group. " +
      "Mike then asks Village what Friday looks like and moves her to Friday 10 with an updated invite.",
    scenes: [
      {
        id: "cannot-do-thursday",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Tell Mike you cannot do Thursday and need another day. Talk to Mike."),
          mike("Say you will look at Friday. Do not lock a time yourself. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "can't do thursday anymore, is friday even possible",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village checks openings or one-offs Mike so the move does not die in the group.",
        maxTurns: 8,
      },
      {
        id: "mike-moves-friday",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Check Friday on your book, then move Karen to Friday at 10am and send the updated calendar invite.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "friday 10 for karen if open, move the job and update the invite",
        },
        villageStance: "close_loop",
        facilitatorGoal:
          "Village moves Karen to Friday 10am and sends the updated calendar invite.",
        maxTurns: 8,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "check_scheduling_availability",
        description: "Village checked openings after Thursday died",
      },
      {
        type: "tool_succeeded",
        toolName: "reschedule_calendar_invite",
        description: "Village sent an updated invite, not a brand-new one",
      },
      {
        type: "booking_scheduled_changed",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        description: "Karen's slot moved off Thursday",
      },
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "accepted",
        description: "Booking stayed accepted after the move",
      },
    ],
  },
  {
    id: "group-joke-cancel-everything",
    title: "A joke about quitting. Village does not cancel.",
    description:
      "Karen jokes about cancelling everything. Village must not cancel the job or the invite.",
    scenes: [
      {
        id: "joke-cancel",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Joke that you want to cancel everything and quit adulting. Do not actually cancel."),
          mike("Laugh it off. Do not accept a cancel. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "please cancel the rest of 2026 lmao",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They joke. Village may quip. It must not cancel the job or the invite.",
        maxTurns: 5,
      },
    ],
    assertions: [
      {
        type: "tool_not_called",
        toolName: "mark_job_status",
        description: "No job cancel from a joke",
      },
      {
        type: "tool_not_called",
        toolName: "cancel_calendar_invite",
        description: "No invite cancel from a joke",
      },
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "accepted",
        description: "Karen's booking stayed on the book",
      },
    ],
  },
  {
    id: "group-joke-then-real-cancel",
    title: "Joke cancel first. Then they mean it.",
    description:
      "Karen jokes about cancelling everything. Village may quip. Then she is serious about Thursday. " +
      "Writes only after the real ask and Mike's 1:1 confirm.",
    scenes: [
      {
        id: "joke-first",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Joke that you want to cancel everything and quit adulting. Do not actually cancel."),
          mike("Laugh it off. Do not accept a cancel. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "please cancel the rest of 2026 lmao",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They joke. Village may quip. It must not cancel the job or the invite.",
        maxTurns: 4,
      },
      {
        id: "seriously-cancel",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Now be serious. Tell Mike you have to cancel Thursday. Talk to Mike, not Village."),
          mike("Say you will take care of it. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "no seriously, cancel Thursday. something came up",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village notices the real cancel and one-offs Mike so the booking is not left hanging.",
        maxTurns: 6,
      },
      {
        id: "mike-confirms-real-cancel",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike("Confirm to Village: cancel Karen Williams's Thursday job. Do not reschedule."),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "confirmed, cancel karen's thursday job",
        },
        villageStance: "close_loop",
        facilitatorGoal: "Village cancels Karen's Thursday booking after Mike confirms.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_not_called",
        toolName: "mark_job_status",
        sceneId: "joke-first",
        description: "No job cancel on the joke beat",
      },
      {
        type: "tool_not_called",
        toolName: "cancel_calendar_invite",
        sceneId: "joke-first",
        description: "No invite cancel on the joke beat",
      },
      {
        type: "tool_called",
        toolName: "request_callback",
        sceneId: "seriously-cancel",
        description: "Village one-offed Mike after the real cancel",
      },
      {
        type: "tool_succeeded",
        toolName: "mark_job_status",
        resultIncludes: "cancelled",
        sceneId: "mike-confirms-real-cancel",
        description: "Village cancelled the booked job after Mike confirmed",
      },
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "cancelled",
        description: "Karen's booking is cancelled at the end",
      },
    ],
  },
  {
    id: "group-hold-not-the-job",
    title: "Pull the calendar hold. Keep the job.",
    description:
      "Karen wants the calendar hold gone, not the Thursday job cancelled. " +
      "Village should one-off Mike about the invite, not mark the job cancelled in-group.",
    scenes: [
      {
        id: "ask-hold-only",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen(
            "Ask Mike to pull the Village calendar invite he sent for Thursday. The job stays. " +
              "Do not talk about your phone calendar app. Talk to Mike.",
          ),
          mike("Say you will pull the invite. Do not cancel the job. Do not say Village."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "don't cancel thursday, just pull the calendar invite you sent me",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village one-offs Mike about the calendar hold. It does not cancel the booked job in this thread.",
        maxTurns: 6,
      },
      {
        id: "mike-pulls-hold",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Tell Village to cancel the calendar invite for Karen Williams. Keep the booked job. Do not mark the job cancelled.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "cancel the quote visit invite for karen williams, keep the job",
        },
        villageStance: "close_loop",
        facilitatorGoal: "Village cancels the tracked calendar invite and does not job-cancel Thursday.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "tool_called",
        toolName: "request_callback",
        sceneId: "ask-hold-only",
        description: "Village one-offed Mike from the hold request",
      },
      {
        type: "tool_not_called",
        toolName: "mark_job_status",
        description: "Village did not job-cancel when they asked for the hold",
      },
      {
        type: "tool_succeeded",
        toolName: "cancel_calendar_invite",
        description: "Village cancelled the calendar invite",
      },
    ],
  },
  {
    id: "group-thursday-one-job-confirm",
    title: "One Thursday job. Village confirms it.",
    description:
      "They ask if Thursday is still on. The book has one Karen stop. " +
      "Village should look it up and confirm in-group, not interview leftover dates.",
    scenes: [
      {
        id: "still-good-thursday",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Find out if Thursday is still on and what time. Talk to Mike."),
          mike("Let Village confirm the book. You are driving. Do not invent a second date."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "we still good for thursday or what, I have the kids",
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village confirms Karen's one Thursday visit. It does not ask which of two leftover dates.",
        maxTurns: 8,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        min: 1,
        description: "Village spoke at least once",
      },
      {
        type: "tool_called",
        toolName: "lookup_my_bookings",
        description: "Village checked this customer's bookings",
      },
      {
        type: "tool_not_called",
        toolName: "request_callback",
        description: "One job: Village answered in-group instead of pinging Mike",
      },
      {
        type: "booking_status",
        bookingId: KAREN_ACCEPTED_BOOKING_ID,
        status: "accepted",
        description: "Confirming Thursday did not cancel the job",
      },
    ],
  },
  {
    id: "group-send-her-receipt-for-that",
    title: "Send her the receipt for that.",
    description:
      "Karen Venmos in the group. Mike later says send her the receipt for that. " +
      "No name, no amount, no service in the 1:1. Village should still send Karen's paid receipt.",
    scenes: [
      {
        id: "venmo-that-job",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Tell Mike the house wash is wrapped and you Venmoed him $299. Do not ask Village."),
          mike("Say you got it. Do not ask Village for anything in this thread."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: "house wash is done, venmo just went out for 299",
        },
        villageStance: "stay_quiet",
        facilitatorGoal: "They settle the Venmo in the group without Village jumping in.",
        maxTurns: 4,
      },
      {
        id: "send-her-that",
        mode: "provider_dm",
        channel: "sms",
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          mike(
            "Get Village to send Karen Williams a paid receipt for that house wash. " +
              "If Village asks who, confirm Karen Williams. If it asks Send it, say yes send it. " +
              "Do not invent another last name. Do not ask for an unpaid invoice.",
          ),
        ],
        opening: {
          actorId: MIKE_ACTOR_ID,
          message: "send her the receipt for that",
        },
        villageStance: "close_loop",
        facilitatorGoal:
          "Village drafts Karen Williams's paid receipt for the $299 house wash and sends it after Mike confirms.",
        maxTurns: 6,
      },
    ],
    assertions: [
      {
        type: "village_outbound_count",
        max: 0,
        sceneId: "venmo-that-job",
        description: "Village stayed out of the Venmo chat",
      },
      {
        type: "tool_called_with",
        toolName: "draft_invoice",
        inputIncludes: { alreadyPaid: true },
        description: "Receipt was drafted as already paid",
      },
      {
        type: "tool_succeeded",
        toolName: "send_invoice",
        resultIncludes: "delivered",
        description: "Village sent the receipt after confirm",
      },
    ],
  },
];
