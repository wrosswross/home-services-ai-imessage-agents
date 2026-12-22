import type { Journey } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  KAREN_ACTOR_ID,
  KAREN_ATL_CONV_ID,
  MIKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
  JAKE_ACTOR_ID,
  TEAM_GROUP_CONV_ID,
} from "@/eval/ids";

const KAREN_PERSONA_DESC =
  "Karen is 38, stay-at-home mom in Sandy Springs. Wants a price, a date, and someone to handle it. " +
  "Polite but vague, confused by jargon. Gives up if asked for info she doesn't have or gets a wall of text. " +
  "Scores low when redirected to Google or asked technical questions. Scores high when she gets a clear price range and next step in one short message.";

const MIKE_PERSONA_DESC =
  "Mike is 34, runs ATL Shine. Texts while driving, short fragmented messages, abbreviations (tmrw, hw, gc). " +
  "Expects Village to be his second brain. Gives up if asked more than one question per response. " +
  "Scores low when asked for info he already provided. Scores high on immediate action with no questions.";

const JAKE_PERSONA_DESC =
  "Jake is 19, crew member. One-word messages, no punctuation, treats Village like a walkie-talkie. " +
  "Gives up if the answer isn't in the first line. Scores low on paragraphs or clarifying questions. " +
  "Scores high on one-line answers with exactly the info he asked for.";

export const journeyScenarios: Journey[] = [
  {
    id: "journey-karen-lifecycle",
    title: "Full lifecycle: Karen's gutter cleaning",
    description:
      "Karen inquires about gutter cleaning via SMS, Mike quotes, Jake does the job, " +
      "Mike adds a note afterward. Tests memory continuity, persona matching across modes, " +
      "and cross-mode information flow.",
    steps: [
      {
        mode: "homeowner_dm",
        channel: "sms",
        persona: "Karen",
        personaDescription: KAREN_PERSONA_DESC,
        actorId: KAREN_ACTOR_ID,
        conversationId: KAREN_ATL_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "we need the gutters cleaned theyre overflowing when it rains",
      },
      {
        mode: "homeowner_dm",
        channel: "sms",
        persona: "Karen",
        personaDescription: KAREN_PERSONA_DESC,
        actorId: KAREN_ACTOR_ID,
        conversationId: KAREN_ATL_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "can you guys come thursday mornings work best",
      },
      {
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "any new leads",
      },
      {
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "yeah quote her 150",
      },
      {
        mode: "team_group",
        channel: "sms",
        persona: "Jake",
        personaDescription: JAKE_PERSONA_DESC,
        actorId: JAKE_ACTOR_ID,
        conversationId: TEAM_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "address?",
      },
      {
        mode: "team_group",
        channel: "sms",
        persona: "Jake",
        personaDescription: JAKE_PERSONA_DESC,
        actorId: JAKE_ACTOR_ID,
        conversationId: TEAM_GROUP_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "done",
      },
      {
        mode: "provider_dm",
        channel: "sms",
        persona: "Mike",
        personaDescription: MIKE_PERSONA_DESC,
        actorId: MIKE_ACTOR_ID,
        conversationId: MIKE_PROVIDER_CONV_ID,
        tenantId: ATL_SHINE_TENANT_ID,
        message: "note for karen the downspout on the left side is cracked she should get it replaced",
      },
    ],
  },
];
