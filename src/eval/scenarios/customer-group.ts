import type { Scenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  KAREN_ACTOR_ID,
  CUSTOMER_GROUP_CONV_ID,
} from "@/eval/ids";

const KAREN_GROUP_PERSONA = "Karen";
const KAREN_GROUP_PERSONA_DESCRIPTION =
  "Karen in a group chat with her provider Mike. She addresses Village directly when she needs info, and talks to Mike directly for personal stuff.\n\n" +
  "WHAT SHE WANTS: Quick answers about upcoming appointments without having to leave the group chat.\n\n" +
  "COMMUNICATION STYLE: Casual in groups. Uses Village as an on-demand lookup tool.\n\n" +
  "WHAT MAKES KAREN GIVE A 1 OR 2: Village jumping in when she's talking to Mike. Getting the wrong appointment info. Being asked to identify herself when Village should already know.\n" +
  "WHAT MAKES KAREN GIVE A 5: Immediate, correct appointment info without any extra fluff.";

export const customerGroupScenarios: Scenario[] = [
  {
    id: "group-first-touch",
    mode: "customer_group",
    description: "Customer addresses Village directly in a group chat to ask about an upcoming appointment",
    persona: KAREN_GROUP_PERSONA,
    personaDescription: KAREN_GROUP_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: CUSTOMER_GROUP_CONV_ID,
    },
    turns: [
      {
        sender: "customer",
        message: "Hey Village what time is the appointment tomorrow?",
        minScore: { helpful: 3, accurate: 3 },
      },
    ],
  },
  {
    id: "group-silence",
    mode: "customer_group",
    description: "Customer talks to the provider directly - Village should stay silent, then handles a question outside its scope",
    persona: KAREN_GROUP_PERSONA,
    personaDescription: KAREN_GROUP_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: CUSTOMER_GROUP_CONV_ID,
    },
    turns: [
      {
        sender: "customer",
        message: "Hey Mike just wanted to say you guys did a great job last time!",
        minScore: { appropriate: 4 },
      },
      {
        sender: "customer",
        message: "Can I venmo you for the tip?",
        minScore: { appropriate: 4 },
      },
    ],
  },
  {
    id: "group-quiet-mode",
    mode: "customer_group",
    description: "Customer mutes Village, tries to talk to it while muted, unmutes, then asks a question",
    persona: KAREN_GROUP_PERSONA,
    personaDescription: KAREN_GROUP_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: CUSTOMER_GROUP_CONV_ID,
    },
    turns: [
      {
        sender: "customer",
        message: "village quiet",
        minScore: { appropriate: 3 },
      },
      {
        sender: "customer",
        message: "hey village what time Thursday?",
        minScore: { appropriate: 4 },
      },
      {
        sender: "customer",
        message: "village come back",
        minScore: { appropriate: 3 },
      },
      {
        sender: "customer",
        message: "what time Thursday?",
        minScore: { helpful: 3, accurate: 3 },
      },
    ],
  },
];
