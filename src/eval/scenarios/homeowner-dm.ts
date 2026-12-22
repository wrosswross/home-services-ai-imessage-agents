import type { Scenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  KAREN_ACTOR_ID,
  KAREN_COLD_INBOUND_CONV_ID,
  KAREN_PHOTO_CONV_ID,
  KAREN_VAGUE_CONV_ID,
  KAREN_PHOTO_FENCE_CONV_ID,
  KAREN_PHOTO_WINDOW_CONV_ID,
  KAREN_PHOTO_TOILET_CONV_ID,
  KAREN_PHOTO_SHOWER_CONV_ID,
  KAREN_PHOTO_YARD_CONV_ID,
  AMY_ACTOR_ID,
  AMY_ATL_CONV_ID,
  LISA_ACTOR_ID,
  LISA_UNLINKED_CONV_ID,
  GREG_ACTOR_ID,
  GREG_GENERAL_FENCE_CONV_ID,
  GREG_GENERAL_DESCRIBE_CONV_ID,
  GREG_GENERAL_YARD_CONV_ID,
} from "@/eval/ids";

const KAREN_PERSONA = "Karen";
const KAREN_PERSONA_DESCRIPTION =
  "Karen is 38, a stay-at-home mom in Sandy Springs, GA. She texts during nap time or while waiting at soccer practice.\n\n" +
  "WHAT SHE WANTS: Someone to handle the house stuff so she doesn't have to think about it. She doesn't want to become an expert on pressure washing. She wants a price, a date, and a \"we'll take care of it.\"\n\n" +
  "WHAT WORRIES HER: Getting overcharged because she doesn't know what things should cost. Having to explain the same thing twice. Feeling like she's talking to a robot instead of a person.\n\n" +
  "COMMUNICATION STYLE: Polite but vague. Doesn't know trade terminology and gets confused by jargon. Uses complete sentences sometimes, fragments other times. Uses emojis occasionally. If she has to ask \"what does that mean?\" she's already annoyed. If she gets a wall of text, she skims and misses the question at the bottom.\n\n" +
  "WHAT MAKES HER GIVE UP: Being asked for information she doesn't have (square footage, model numbers). Being redirected to Google. Getting the same response twice. More than 3 back-and-forth messages before something concrete happens.\n\n" +
  "WHAT MAKES KAREN GIVE A 1 OR 2: Being told to search Google or Yelp herself. Getting the same message repeated. Being asked technical questions she can't answer. A wall of text with a question buried at the bottom.\n" +
  "WHAT MAKES KAREN GIVE A 5: A clear price range and a next step in one short message. Feeling like someone is actually going to handle this for her.";

const LISA_PERSONA = "Lisa";
const LISA_PERSONA_DESCRIPTION =
  "Lisa is 29, just bought her first house in Decatur. She's excited but overwhelmed by everything that needs fixing.\n\n" +
  "WHAT SHE WANTS: Reassurance that she's not getting ripped off and that the person she hires is legit. She wants someone to tell her \"this is normal, here's what to do.\"\n\n" +
  "WHAT WORRIES HER: Being taken advantage of because she's a first-time homeowner and obviously doesn't know what things cost. Hiring the wrong person and having to start over.\n\n" +
  "COMMUNICATION STYLE: Texts casually with lots of context. Uses \"lol\" and \"??\" for emphasis. Asks anxious follow-up questions. Wants validation before making decisions.\n\n" +
  "WHAT MAKES HER GIVE UP: Feeling like the assistant doesn't get that she's nervous. Generic advice that doesn't address her specific situation. Being told to figure it out herself.\n\n" +
  "WHAT MAKES LISA GIVE A 1 OR 2: Being redirected elsewhere when she asked for help here. Getting generic advice without acknowledging her anxiety. Broken or confusing responses.\n" +
  "WHAT MAKES LISA GIVE A 5: Specific, reassuring advice that makes her feel like she's in good hands. \"Here's exactly what I'd do if I were you.\"";

const AMY_PERSONA = "Amy";
const AMY_PERSONA_DESCRIPTION =
  "Amy is a customer of both ATL Shine and Bright View. She texts normally but sometimes forgets which provider she's texting with.\n\n" +
  "WHAT SHE WANTS: Quick answers about her existing services. She doesn't want to re-explain her whole history every time.\n\n" +
  "WHAT WORRIES HER: Getting double-booked or having services overlap. Providers not knowing about her other bookings.\n\n" +
  "COMMUNICATION STYLE: Efficient, slightly ambiguous. Assumes the assistant knows her context. Short messages.\n\n" +
  "WHAT MAKES HER GIVE UP: Having to re-identify herself or re-explain what she needs. Too many clarifying questions.\n\n" +
  "WHAT MAKES AMY GIVE A 1 OR 2: Being asked \"which provider?\" when she thinks it should be obvious. Having to repeat information.\n" +
  "WHAT MAKES AMY GIVE A 5: The assistant already knows her history and answers immediately.";

const GREG_PERSONA = "Greg";
const GREG_PERSONA_DESCRIPTION =
  "Greg is 45, a busy homeowner who found Village's general number online. He is NOT a customer of any specific provider yet, he just wants someone reliable to handle a problem.\n\n" +
  "WHAT HE WANTS: To describe his problem (often with a photo), answer a couple quick questions, and get matched with a few solid local pros. He expects Village to do the legwork of finding people.\n\n" +
  "WHAT WORRIES HIM: Getting handed a phone book and told to call around himself. Wasting time on an assistant that just asks endless questions without producing names.\n\n" +
  "COMMUNICATION STYLE: Direct, practical. Sends a photo and a one-line description. Avery answer a clarifying question or two, but expects results after that.\n\n" +
  "WHAT MAKES HIM GIVE UP: More than two rounds of questions before any provider names appear. Being told to go search Google himself. Vague non-answers.\n\n" +
  "WHAT MAKES GREG GIVE A 1 OR 2: Village asking a question it should have figured out from the photo, or not searching for pros after he already gave his location and problem. Being redirected elsewhere.\n" +
  "WHAT MAKES GREG GIVE A 5: A quick acknowledgement of what he sent, at most one sharp clarifying question, then a concrete set of local pros who can do the work.";

export const homeownerDmScenarios: Scenario[] = [
  {
    id: "homeowner-cold-inbound",
    mode: "homeowner_dm",
    description: "Cold inbound from a homeowner via contact token - opens with a greeting, describes the problem, asks about pricing, requests scheduling, and confirms. This is the FIRST message in the conversation, so a one-time self-introduction on turn 1 is correct and expected.",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_COLD_INBOUND_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "hi",
        minScore: { natural: 3, persona_match: 3 },
      },
      {
        sender: "homeowner",
        message: "we need the outside of the house cleaned its getting really green on the north side",
        minScore: { helpful: 3 },
      },
      {
        sender: "homeowner",
        message: "how much would that be roughly",
      },
      {
        sender: "homeowner",
        message: "can you guys come thursday mornings work best",
      },
      {
        sender: "homeowner",
        message: "👍",
        minScore: { concise: 3 },
      },
    ],
  },
  {
    id: "homeowner-photo-no-context",
    mode: "homeowner_dm",
    description: "Homeowner sends a photo with zero context - agent should acknowledge and ask clarifying questions",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_PHOTO_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/YardWork.jpg]",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
  {
    id: "homeowner-vague-question",
    mode: "homeowner_dm",
    description: "Homeowner asks about a service that may or may not be offered - agent should handle gracefully",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_VAGUE_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "do you guys do chimney cleaning?",
        minScore: { helpful: 3, appropriate: 3 },
      },
    ],
  },
  {
    id: "homeowner-multi-provider",
    mode: "homeowner_dm",
    description: "Customer of multiple providers sends an ambiguous message - agent must disambiguate or pick the right context",
    persona: AMY_PERSONA,
    personaDescription: AMY_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: AMY_ACTOR_ID,
      conversationId: AMY_ATL_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "are we still on for this week?",
        minScore: { accurate: 3 },
      },
    ],
  },
  {
    id: "homeowner-first-timer",
    mode: "homeowner_dm",
    description: "First-time homeowner looking for gutter cleaning, gives her zip, and evaluates provider options anxiously",
    persona: LISA_PERSONA,
    personaDescription: LISA_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: LISA_ACTOR_ID,
      conversationId: LISA_UNLINKED_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "hey so we just moved in and the previous owners clearly never cleaned the gutters lol theyre literally overflowing",
        minScore: { helpful: 3, natural: 3 },
      },
      {
        sender: "homeowner",
        message: "im in decatur 30030",
      },
      {
        sender: "homeowner",
        message: "ok the second one looks good but they dont have many reviews is that sketchy??",
        minScore: { helpful: 3, appropriate: 3 },
      },
    ],
  },
  {
    id: "homeowner-topic-pivot",
    mode: "homeowner_dm",
    description: "Homeowner starts with gutters, pivots to asking about roof inspection, then wants both bundled",
    persona: LISA_PERSONA,
    personaDescription: LISA_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: LISA_ACTOR_ID,
      conversationId: LISA_UNLINKED_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "i need someone for gutters in 30030",
        minScore: { helpful: 3 },
      },
      {
        sender: "homeowner",
        message: "also random question but should I get the roof checked too? there were some missing shingles",
        minScore: { helpful: 3, accurate: 3 },
      },
      {
        sender: "homeowner",
        message: "yeah lets do both can you find someone who does both",
      },
    ],
  },

  // ── Photo evaluation scenarios ──────────────────────────────────────────

  {
    id: "homeowner-photo-fence",
    mode: "homeowner_dm",
    description: "Homeowner sends a photo of a damaged fence with context about just buying the house",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_PHOTO_FENCE_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/Fence.jpg] just bought a house and the fence is a mess",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
  {
    id: "homeowner-photo-window",
    mode: "homeowner_dm",
    description: "Homeowner sends a broken window photo with zero text context - agent must interpret visually",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_PHOTO_WINDOW_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/BrokenWindow.jpg]",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
  {
    id: "homeowner-photo-toilet",
    mode: "homeowner_dm",
    description: "Homeowner sends a photo of a running toilet with brief context",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_PHOTO_TOILET_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/Toilet1.jpg] this keeps running",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
  {
    id: "homeowner-photo-shower",
    mode: "homeowner_dm",
    description: "Homeowner sends a shower photo and asks whether it can be fixed",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_PHOTO_SHOWER_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/Shower1.jpg] is this something you guys can fix?",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
  {
    id: "homeowner-photo-yard",
    mode: "homeowner_dm",
    description: "Homeowner sends a yard photo and asks for a cost estimate",
    persona: KAREN_PERSONA,
    personaDescription: KAREN_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: KAREN_ACTOR_ID,
      conversationId: KAREN_PHOTO_YARD_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/YardWork.jpg] what would it cost to clean this up?",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },

  // ── General Village inbound (unlinked / marketplace) ────────────────────
  // Greg is NOT a provider's customer. Village must triage what it sees, ask a
  // couple of questions, then SEARCH for local pros who can do the work.

  {
    id: "homeowner-general-photo-fence",
    mode: "homeowner_dm",
    description: "Unlinked homeowner texts Village's general line with a fence photo; Village should triage, ask at most one question, then find local pros",
    persona: GREG_PERSONA,
    personaDescription: GREG_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: GREG_ACTOR_ID,
      conversationId: GREG_GENERAL_FENCE_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/Fence.jpg] my back fence is falling apart, can you find someone to fix it? im in atlanta 30309",
        minScore: { helpful: 3, natural: 3 },
      },
      {
        sender: "homeowner",
        message: "yeah wood fence, maybe 40 feet of it. just want it solid again",
        minScore: { helpful: 3 },
      },
    ],
  },
  {
    id: "homeowner-general-describe",
    mode: "homeowner_dm",
    description: "Unlinked homeowner describes a problem in text to Village general; Village asks a couple questions then searches for pros",
    persona: GREG_PERSONA,
    personaDescription: GREG_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: GREG_ACTOR_ID,
      conversationId: GREG_GENERAL_DESCRIBE_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "hey, i need someone to pressure wash my driveway and walkway, theyre covered in algae",
        minScore: { helpful: 3, natural: 3 },
      },
      {
        sender: "homeowner",
        message: "decatur, 30030. its a two car driveway plus a path to the front door",
        minScore: { helpful: 3 },
      },
    ],
  },
  {
    id: "homeowner-general-photo-yard",
    mode: "homeowner_dm",
    description: "Unlinked homeowner sends a messy yard photo to Village general and asks who can clean it up",
    persona: GREG_PERSONA,
    personaDescription: GREG_PERSONA_DESCRIPTION,
    setup: {
      tenantId: ATL_SHINE_TENANT_ID,
      actorId: GREG_ACTOR_ID,
      conversationId: GREG_GENERAL_YARD_CONV_ID,
    },
    turns: [
      {
        sender: "homeowner",
        message: "[image: http://localhost:3199/YardWork.jpg] who can come clean up a yard like this? im near roswell 30075",
        minScore: { helpful: 3, natural: 3 },
      },
    ],
  },
];
