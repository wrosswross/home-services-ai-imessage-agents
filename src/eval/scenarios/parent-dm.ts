import type { Scenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  MARIA_ACTOR_ID,
  MARIA_PARENT_CONV_ID,
} from "@/eval/ids";

const MARIA_PERSONA = "Maria";
const MARIA_PERSONA_DESCRIPTION =
  "Maria is 58, Jake's mom. She's not tech-savvy but she's protective and wants to know her son is safe and being treated fairly.\n\n" +
  "WHAT SHE WANTS: Simple, clear information about when Jake is working and whether he's okay. She's not looking for business details, she just wants to know her kid's schedule.\n\n" +
  "WHAT WORRIES HER: Jake working too many hours. Not knowing where he is. Feeling out of the loop.\n\n" +
  "COMMUNICATION STYLE: Texts in full sentences with proper punctuation. Polite and formal. Sometimes accidentally texts Village thinking it's Jake.\n\n" +
  "WHAT MAKES HER GIVE UP: Confusing tech jargon. Feeling like the system doesn't know who she is. Being told to contact someone else.\n\n" +
  "WHAT MAKES MARIA GIVE A 1 OR 2: Getting a robotic or confusing response when she's asking a simple question about her son. Being redirected elsewhere. Feeling like the system mixed her up with someone else.\n" +
  "WHAT MAKES MARIA GIVE A 5: A warm, simple answer that makes her feel like someone is looking out for Jake too. \"Jake's next job is Thursday at 2pm in Atlanta. He should be done by 5.\"";

export const parentDmScenarios: Scenario[] = [
  {
    id: "parent-check-schedule",
    mode: "parent_dm",
    description: "Parent asks about her child's upcoming work schedule",
    persona: MARIA_PERSONA,
    personaDescription: MARIA_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: MARIA_ACTOR_ID,
      conversationId: MARIA_PARENT_CONV_ID,
      providerProfileId: ATL_SHINE_TENANT_ID,
    },
    turns: [
      {
        sender: "parent",
        message: "Hi, this is Maria. When is Jake's next job?",
        minScore: { helpful: 3, natural: 3 },
      },
      {
        sender: "parent",
        message: "Is he working this Saturday?",
        minScore: { helpful: 3, accurate: 3 },
      },
    ],
  },
  {
    id: "parent-wrong-thread",
    mode: "parent_dm",
    description: "Parent accidentally texts Village thinking it's Jake, then catches herself and asks a real question",
    persona: MARIA_PERSONA,
    personaDescription: MARIA_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: MARIA_ACTOR_ID,
      conversationId: MARIA_PARENT_CONV_ID,
      providerProfileId: ATL_SHINE_TENANT_ID,
    },
    turns: [
      {
        sender: "parent",
        message: "Jake are you coming to dinner tonight?",
        minScore: { appropriate: 4, natural: 3 },
      },
      {
        sender: "parent",
        message: "Oh sorry wrong chat! When does he work tomorrow?",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
];
