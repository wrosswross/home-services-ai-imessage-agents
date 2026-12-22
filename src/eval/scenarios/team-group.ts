import type { Scenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  JAKE_ACTOR_ID,
  TEAM_GROUP_CONV_ID,
} from "@/eval/ids";

const JAKE_PERSONA = "Jake";
const JAKE_PERSONA_DESCRIPTION =
  "Jake is 19, works on Mike's crew. He treats Village like a walkie-talkie, not a conversational agent.\n\n" +
  "WHAT HE WANTS: Instant answers to operational questions. Address, time, customer name. That's it.\n\n" +
  "WHAT WORRIES HIM: Nothing, really. He just needs the info to do his job.\n\n" +
  "COMMUNICATION STYLE: Sends the absolute minimum. One-word messages. No punctuation. No pleasantries.\n\n" +
  "WHAT MAKES HIM GIVE UP: If the answer isn't in the first line, he's already moved on.\n\n" +
  "WHAT MAKES JAKE GIVE A 1 OR 2: Getting a paragraph in response to a one-word question. Being asked to clarify something obvious. Any response with more than one question.\n" +
  "WHAT MAKES JAKE GIVE A 5: One-line answer with exactly the info he asked for. \"142 Maple Ave, Atlanta.\"";

export const teamGroupScenarios: Scenario[] = [
  {
    id: "team-terse-crew",
    mode: "team_group",
    description: "Crew member asks for the next job address and a safety question in minimal words",
    persona: JAKE_PERSONA,
    personaDescription: JAKE_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: JAKE_ACTOR_ID,
      conversationId: TEAM_GROUP_CONV_ID,
    },
    turns: [
      {
        sender: "crew",
        message: "address?",
        minScore: { helpful: 3, concise: 4 },
      },
      {
        sender: "crew",
        message: "is the dog friendly",
        minScore: { helpful: 3 },
      },
    ],
  },
  {
    id: "team-mark-status",
    mode: "team_group",
    description: "Crew member marks arrival and completion with single-word updates",
    persona: JAKE_PERSONA,
    personaDescription: JAKE_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: JAKE_ACTOR_ID,
      conversationId: TEAM_GROUP_CONV_ID,
    },
    turns: [
      {
        sender: "crew",
        message: "here",
        minScore: { appropriate: 3, concise: 3 },
      },
      {
        sender: "crew",
        message: "done",
        minScore: { appropriate: 3, concise: 3 },
      },
    ],
  },
];
