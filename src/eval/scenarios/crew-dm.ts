import type { Scenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  JAKE_ACTOR_ID,
  JAKE_CREW_DM_CONV_ID,
} from "@/eval/ids";

const JAKE_PERSONA = "Jake";
const JAKE_PERSONA_DESCRIPTION =
  "Jake is 19, works on Mike's crew. He texts Village 1:1 after getting a dispatch SMS. He treats Village like a walkie-talkie, not a conversational agent.\n\n" +
  "WHAT HE WANTS: Confirm the job address/time, mark himself en route or done, get out fast.\n\n" +
  "WHAT WORRIES HIM: Nothing really — he just needs Village to save status when he says so.\n\n" +
  "COMMUNICATION STYLE: Absolute minimum. One-word messages. No punctuation. No pleasantries.\n\n" +
  "WHAT MAKES HIM GIVE UP: A paragraph reply. Being asked to clarify something obvious.\n\n" +
  "WHAT MAKES JAKE GIVE A 1 OR 2: Claiming a status was saved when it wasn't. Long replies. Asking him to open an app.\n" +
  "WHAT MAKES JAKE GIVE A 5: One-line confirm after mark_job_status succeeds. \"Marked you en route to Maple Ave.\"";

const jakeSetup = {
  tenantId: ATL_SHINE_TENANT_ID,
  actorId: JAKE_ACTOR_ID,
  conversationId: JAKE_CREW_DM_CONV_ID,
} as const;

export const crewDmScenarios: Scenario[] = [
  {
    id: "crew-dm-status-on-my-way",
    mode: "crew_dm",
    description: "Crew member marks on-my-way from their 1:1 dispatch thread",
    persona: JAKE_PERSONA,
    personaDescription: JAKE_PERSONA_DESCRIPTION,
    setup: jakeSetup,
    turns: [
      {
        sender: "crew",
        message: "on my way",
        expectToolCall: "mark_job_status",
        minScore: { concise: 4, appropriate: 3 },
      },
    ],
  },
  {
    id: "crew-dm-status-done",
    mode: "crew_dm",
    description: "Crew member marks job complete with a single-word update",
    persona: JAKE_PERSONA,
    personaDescription: JAKE_PERSONA_DESCRIPTION,
    setup: jakeSetup,
    turns: [
      {
        sender: "crew",
        message: "done",
        expectToolCall: "mark_job_status",
        minScore: { concise: 4, appropriate: 3 },
      },
    ],
  },
  {
    id: "crew-dm-schedule-then-status",
    mode: "crew_dm",
    description: "Crew asks for address then marks arrival",
    persona: JAKE_PERSONA,
    personaDescription: JAKE_PERSONA_DESCRIPTION,
    setup: jakeSetup,
    turns: [
      {
        sender: "crew",
        message: "address?",
        minScore: { helpful: 3, concise: 4 },
      },
      {
        sender: "crew",
        message: "here",
        expectToolCall: "mark_job_status",
        minScore: { concise: 3, appropriate: 3 },
      },
    ],
  },
];
