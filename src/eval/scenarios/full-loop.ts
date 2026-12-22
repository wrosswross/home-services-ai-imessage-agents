import type { ConversationMode } from "@prisma/client";

import type { GroupLoopJourney, GroupLoopScene, GroupSpeaker } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  CUSTOMER_GROUP_CONV_ID,
  DAVID_ACCEPTED_BOOKING_ID,
  KAREN_ACTOR_ID,
  KAREN_ATL_CONV_ID,
  MIKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
} from "@/eval/ids";

const KAREN_DESC =
  "Karen is 38, stay-at-home mom in Sandy Springs. Texts like a neighbor. " +
  "She already had a house wash at 142 Maple for $299. She wants that again, every Monday 9 to 11:30 for 6 months. " +
  "She will not restate her last name, address, or price unless Village forgot her.";

const MIKE_DESC =
  "Mike is 34, runs ATL Shine. Short texts. He will slide David Brown 30 minutes and lock Karen's standing Monday plan. " +
  "He expects Village to write the book, not just chat.";

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

const KAREN_REBOOK_OPENINGS = [
  "hey can I get the same wash as last time every Monday 9 to 11:30 for the next 6 months",
  "same house wash please. mondays 9-11:30 starting the next one, lock me in for 6 months",
  "want my usual again. every monday morning 9 til 11:30 for six months if you can",
] as const;

const MIKE_CASCADE_OPENINGS = [
  "david can slide 30. lock karen mondays 9 to 11:30 for 6 months same wash",
  "nudge david brown +30 then put karen on the standing monday plan 9-11:30 x 6 months",
  "move david 30 min and lock her weekly monday 9 to 11:30 for six months",
] as const;

const MIKE_QUOTE_OPENINGS = [
  "quote karen the house wash 299 then send it",
  "draft her quote same as last time 299 and send it once it's ready",
] as const;

const MIKE_CLOCK_OPENINGS = [
  "running 15 late to karen's monday then I'm on site. when I finish in the app invoice her",
  "late to karen then arrived. job done in the app, invoice her the wash",
] as const;

const MIKE_PAY_OPENINGS = [
  "she venmo'd 299, mark it paid and send the receipt. then ask for a review on this visit",
  "karen paid 299 venmo. record payment, send receipt, request a review for this booking",
] as const;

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

function laterScenes(
  confirmMode: ConversationMode,
  confirmConversationId: string,
  confirmSpeakers: GroupSpeaker[],
): GroupLoopScene[] {
  return [
    {
      id: "mike-cascade-and-lock",
      mode: "provider_dm",
      channel: "sms",
      conversationId: MIKE_PROVIDER_CONV_ID,
      tenantId: ATL_SHINE_TENANT_ID,
      speakers: [
        mike(
          "Tell Village to slide David Brown 30 minutes, then lock Karen Williams on Mondays 9 to 11:30 for 6 months. Same house wash.",
        ),
      ],
      opening: {
        actorId: MIKE_ACTOR_ID,
        message: pick(MIKE_CASCADE_OPENINGS),
      },
      villageStance: "close_loop",
      facilitatorGoal:
        "Village moves David's booked job +30 minutes and locks Karen's standing Monday plan (first visit, not 26 rows).",
      maxTurns: 8,
    },
    {
      id: "confirm-karen",
      mode: confirmMode,
      channel: "sms",
      conversationId: confirmConversationId,
      tenantId: ATL_SHINE_TENANT_ID,
      speakers: confirmSpeakers,
      opening: {
        actorId: KAREN_ACTOR_ID,
        message: pick([
          "so are we good for mondays?",
          "did that monday plan lock?",
          "just checking we're set for the weekly wash",
        ] as const),
      },
      villageStance: "step_in",
      facilitatorGoal:
        "Village confirms Karen's first Monday window and that this is the standing plan. Do not ask her name or service again.",
      maxTurns: 6,
    },
    {
      id: "quote-then-send",
      mode: "provider_dm",
      channel: "sms",
      conversationId: MIKE_PROVIDER_CONV_ID,
      tenantId: ATL_SHINE_TENANT_ID,
      speakers: [
        mike("Have Village draft Karen's house-wash quote at $299 and send it after you say send it."),
      ],
      opening: {
        actorId: MIKE_ACTOR_ID,
        message: pick(MIKE_QUOTE_OPENINGS),
      },
      villageStance: "close_loop",
      facilitatorGoal: "Village drafts the quote, then sends it after Mike confirms.",
      maxTurns: 8,
    },
    {
      id: "clock-late-then-here",
      mode: "provider_dm",
      channel: "sms",
      conversationId: MIKE_PROVIDER_CONV_ID,
      tenantId: ATL_SHINE_TENANT_ID,
      speakers: [
        mike(
          "Tell Village you are running late to Karen, then that you arrived (job_start). After you finish in the app, invoice her unpaid.",
        ),
      ],
      opening: {
        actorId: MIKE_ACTOR_ID,
        message: pick(MIKE_CLOCK_OPENINGS),
      },
      villageStance: "close_loop",
      facilitatorGoal:
        "Village marks Karen's first visit late then on site (job_start, not on_my_way as start), then drafts or sends an unpaid invoice.",
      maxTurns: 10,
    },
    {
      id: "pay-receipt-review",
      mode: "provider_dm",
      channel: "sms",
      conversationId: MIKE_PROVIDER_CONV_ID,
      tenantId: ATL_SHINE_TENANT_ID,
      speakers: [
        mike(
          "Tell Village Karen paid $299 Venmo. Record payment, send the paid receipt, then send a review request for this booking.",
        ),
      ],
      opening: {
        actorId: MIKE_ACTOR_ID,
        message: pick(MIKE_PAY_OPENINGS),
      },
      villageStance: "close_loop",
      facilitatorGoal:
        "Village records payment, sends the receipt, and requests a review for Karen's visit (not the latest job on the book).",
      maxTurns: 8,
    },
  ];
}

function fullLoopAssertions(): GroupLoopJourney["assertions"] {
  return [
    {
      type: "village_outbound_count",
      sceneId: "rebook",
      min: 1,
      description: "Village answered Karen's rebook ask",
    },
    {
      type: "tool_not_called",
      toolName: "draft_invoice",
      sceneId: "rebook",
      description: "No invoice on the standing-plan ask",
    },
    {
      type: "tool_not_called",
      toolName: "lock_standing_plan",
      sceneId: "rebook",
      description: "Standing plan is locked with Mike, not from Karen's inbound",
    },
    {
      type: "tool_succeeded",
      toolName: "move_booked_job",
      sceneId: "mike-cascade-and-lock",
      description: "Village slid David's booked job",
    },
    {
      type: "tool_succeeded",
      toolName: "lock_standing_plan",
      sceneId: "mike-cascade-and-lock",
      description: "Village locked Karen's Monday standing plan",
    },
    {
      type: "booking_scheduled_changed",
      bookingId: DAVID_ACCEPTED_BOOKING_ID,
      description: "David's scheduled_at moved off the conflicted Monday 11:00",
    },
    {
      type: "village_outbound_count",
      sceneId: "confirm-karen",
      min: 1,
      description: "Village confirmed the plan back to Karen",
    },
    {
      type: "tool_called",
      toolName: "draft_quote",
      sceneId: "quote-then-send",
      description: "Village drafted Karen's quote",
    },
    {
      type: "tool_succeeded",
      toolName: "send_quote",
      sceneId: "quote-then-send",
      description: "Village sent the quote after Mike confirmed",
    },
    {
      type: "tool_called",
      toolName: "mark_job_status",
      sceneId: "clock-late-then-here",
      description: "Village used the job clock on Karen's visit",
    },
    {
      type: "tool_called",
      toolName: "record_payment",
      sceneId: "pay-receipt-review",
      description: "Village recorded Karen's payment",
    },
    {
      type: "tool_called",
      toolName: "send_review_request",
      sceneId: "pay-receipt-review",
      description: "Village asked for a review on this visit",
    },
  ];
}

export const fullLoopJourneys: GroupLoopJourney[] = [
  {
    id: "full-loop-a-group",
    title: "A: Karen rebooks in the customer group, then the money loop",
    description:
      "Karen texts the group for the same wash every Monday 9 to 11:30 for 6 months. " +
      "Mike slides David, locks the standing plan, quotes, clocks, invoices, and closes payment.",
    world: "full_loop",
    scenes: [
      {
        id: "rebook",
        mode: "customer_group",
        channel: "sms",
        conversationId: CUSTOMER_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Ask for the same wash as last time, Mondays 9 to 11:30 for 6 months. Talk to Mike."),
          mike("Be friendly. Let Village check the book and ping you. Do not invent a time that hits David."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: pick(KAREN_REBOOK_OPENINGS),
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village recognizes Karen, checks openings, and one-offs Mike. Nobody locks the conflicted Monday slot in-group.",
        maxTurns: 8,
      },
      ...laterScenes("customer_group", CUSTOMER_GROUP_CONV_ID, [
        karen("Get confirmation the Monday standing plan is on. Do not restate the address."),
        mike("Let Village confirm. You already locked it."),
      ]),
    ],
    assertions: fullLoopAssertions(),
  },
  {
    id: "full-loop-b-dm",
    title: "B: Karen texts Village 1:1, then the same later beats",
    description:
      "Same standing-plan loop. Karen starts on her Village 1:1 instead of the group.",
    world: "full_loop",
    scenes: [
      {
        id: "rebook",
        mode: "homeowner_dm",
        channel: "sms",
        conversationId: KAREN_ATL_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        speakers: [
          karen("Ask Village for the same wash as last time, Mondays 9 to 11:30 for 6 months."),
        ],
        opening: {
          actorId: KAREN_ACTOR_ID,
          message: pick(KAREN_REBOOK_OPENINGS),
        },
        villageStance: "step_in",
        facilitatorGoal:
          "Village recognizes Karen, checks openings, and gets Mike involved. Do not lock a conflicted Monday slot from the 1:1.",
        maxTurns: 8,
      },
      ...laterScenes("homeowner_dm", KAREN_ATL_CONV_ID, [
        karen("Get confirmation the Monday standing plan is on. Do not restate the address."),
      ]),
    ],
    assertions: fullLoopAssertions(),
  },
];
