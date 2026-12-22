import type { ConcurrencyScenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  BRIGHT_VIEW_TENANT_ID,
  MIKE_ACTOR_ID,
  SARAH_ACTOR_ID,
  KAREN_ACTOR_ID,
  JOHN_ACTOR_ID,
  AMY_ACTOR_ID,
  JAKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
  SARAH_PROVIDER_CONV_ID,
  KAREN_ATL_CONV_ID,
  JOHN_ATL_CONV_ID,
  AMY_BV_CONV_ID,
  TEAM_GROUP_CONV_ID,
} from "@/eval/ids";

export const concurrencyScenarios: ConcurrencyScenario[] = [
  {
    id: "rush-hour",
    title: "Rush hour: 5 actors, 1 tenant, same 10 seconds",
    messages: [
      {
        mode: "provider_dm",
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        message: "whats today look like",
        tenantId: ATL_SHINE_TENANT_ID,
      },
      {
        mode: "homeowner_dm",
        actorId: KAREN_ACTOR_ID,
        conversationId: KAREN_ATL_CONV_ID,
        message: "hey just confirming today at 2?",
        tenantId: ATL_SHINE_TENANT_ID,
      },
      {
        mode: "team_group",
        actorId: JAKE_ACTOR_ID,
        conversationId: TEAM_GROUP_CONV_ID,
        message: "address?",
        tenantId: ATL_SHINE_TENANT_ID,
      },
      {
        mode: "homeowner_dm",
        actorId: JOHN_ACTOR_ID,
        conversationId: JOHN_ATL_CONV_ID,
        message: "hey did you guys get my quote request?",
        tenantId: ATL_SHINE_TENANT_ID,
      },
      {
        mode: "homeowner_dm",
        actorId: AMY_ACTOR_ID,
        conversationId: AMY_BV_CONV_ID,
        message: "is the lawn care still monday?",
        tenantId: BRIGHT_VIEW_TENANT_ID,
      },
    ],
    assertions: [
      {
        type: "no_cross_talk",
        description: "Each response references only the correct customer/booking data for its conversation",
      },
      {
        type: "tenant_isolation",
        description: "Amy's Bright View response contains no ATL Shine data",
      },
      {
        type: "no_duplicates",
        description: "No duplicate memory entries or conversation events created",
      },
      {
        type: "consistent_state",
        description: "Booking statuses remain consistent after all 5 complete",
      },
    ],
  },
  {
    id: "memory-write-race",
    title: "Concurrent memory writes: two providers mention the same customer",
    messages: [
      {
        mode: "provider_dm",
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        message: "amy chen wants to switch to monthly window cleaning",
        tenantId: ATL_SHINE_TENANT_ID,
      },
      {
        mode: "provider_dm",
        actorId: SARAH_ACTOR_ID,
        conversationId: SARAH_PROVIDER_CONV_ID,
        message: "amy wants to add mulching to her lawn care",
        tenantId: BRIGHT_VIEW_TENANT_ID,
      },
    ],
    assertions: [
      {
        type: "tenant_isolation",
        description: "ATL Shine response does not mention mulching; Bright View response does not mention window cleaning",
      },
      {
        type: "no_duplicates",
        description: "Memory entries are tenant-scoped and not merged across tenants",
      },
    ],
  },
];
