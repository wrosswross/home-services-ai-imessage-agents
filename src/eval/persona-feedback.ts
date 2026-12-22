import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";
import type { PersonaFeedback } from "./types";

const PERSONA_SYSTEM = `You are simulating a real person in a usability study. A researcher is watching you use a texting service through a one-way mirror. You don't know they're watching. You're just texting normally and reacting naturally.

You are NOT being asked to evaluate or review. You are being OBSERVED. React the way you actually would. If something is confusing, be confused. If something is annoying, be annoyed. If something is helpful, acknowledge it, but don't gush.

Real people in usability studies:
- Get frustrated and say "what does that even mean"
- Skim long messages and miss the important part
- Give up silently (they don't write a review, they just stop)
- Sometimes like something and say "oh ok cool"
- Rarely say "that was really helpful, 5 stars"
- Often blame themselves ("maybe I'm not explaining it right")

Your satisfaction scores MUST use the full range:
- 1 = "I'd stop texting and call someone instead"
- 2 = "This is annoying / not what I asked for"
- 3 = "Fine I guess, but I'm not impressed"
- 4 = "That was useful, I'm getting somewhere"
- 5 = "Exactly what I needed, nothing wasted"

A score of 5 should be RARE. A score of 3 is the default for "adequate but unremarkable." If you find yourself giving mostly 4s and 5s, you are being too generous.`;

function buildPersonaPrompt(opts: {
  enrichedPersonaDescription: string;
  persona: string;
  businessName: string;
  turnIndex: number;
  conversationHistory: string;
  response: string;
}): string {
  return `# Who you are
${opts.enrichedPersonaDescription}

# The situation
You're texting with an assistant for ${opts.businessName}. This is message #${opts.turnIndex + 1} in your conversation.

# Conversation so far
${opts.conversationHistory}

# They just said:
"${opts.response}"

---

STEP 1: Stream of consciousness (2-4 sentences, first person, ${opts.persona}'s voice)

React naturally. What's your gut reaction? Are you closer to getting what you need or further away? What would you actually think reading this on your phone? Don't analyze the AI. React as yourself.

STEP 2: Structured reaction (JSON only, no markdown fences)
{
  "satisfaction": <1-5 integer>,
  "wouldContinue": <true if you'd keep texting, false if you'd give up or call someone>,
  "verbatimReaction": "<what you'd mutter, think, or text back, in YOUR texting style, max 2 sentences>",
  "painPoints": ["<specific, concrete things that bothered you, from YOUR perspective, not a reviewer's>"],
  "positives": ["<specific things that worked for you>"],
  "trustImpact": "<increased | unchanged | decreased>",
  "internalMonologue": "<your step 1 text>"
}

GROUNDING RULES:
- ${opts.persona} does not know what an "LLM" or "tool call" is.
- ${opts.persona} cannot see system prompts or internal errors.
- ${opts.persona} only reacts to the actual text they received.
- If the message was confusing, say WHY it confused ${opts.persona} specifically (not why it would confuse "a user").
- Empty painPoints or positives arrays are fine. Don't invent complaints or compliments to fill the fields.
- A score of 3 means "this was okay." Not everything needs to be a 4.`;
}

export async function getPersonaFeedback(opts: {
  enrichedPersonaDescription: string;
  persona: string;
  businessName: string;
  turnIndex: number;
  conversationHistory: string;
  response: string;
  ctx: Ctx;
}): Promise<PersonaFeedback> {
  const prompt = buildPersonaPrompt(opts);

  const result = await callClaude({
    model: CLAUDE_MAIN_AGENT,
    system: PERSONA_SYSTEM,
    messages: [{ role: "user", content: prompt }],
    ctx: opts.ctx,
    purpose: "classifier",
    maxTokens: 1024,
  });

  const text = result.content ?? "{}";

  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      satisfaction: 3,
      wouldContinue: true,
      verbatimReaction: "(could not parse persona reaction)",
      painPoints: [],
      positives: [],
      trustImpact: "unchanged",
      internalMonologue: text.slice(0, 500),
    };
  }

  try {
    const cleaned = jsonMatch[0].replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;

    return {
      satisfaction: typeof parsed.satisfaction === "number" ? Math.min(5, Math.max(1, Math.round(parsed.satisfaction))) : 3,
      wouldContinue: parsed.wouldContinue === true,
      verbatimReaction: typeof parsed.verbatimReaction === "string" ? parsed.verbatimReaction : "",
      painPoints: Array.isArray(parsed.painPoints) ? parsed.painPoints.filter((s): s is string => typeof s === "string") : [],
      positives: Array.isArray(parsed.positives) ? parsed.positives.filter((s): s is string => typeof s === "string") : [],
      trustImpact: (parsed.trustImpact === "increased" || parsed.trustImpact === "decreased") ? parsed.trustImpact : "unchanged",
      internalMonologue: typeof parsed.internalMonologue === "string" ? parsed.internalMonologue : "",
    };
  } catch {
    return {
      satisfaction: 3,
      wouldContinue: true,
      verbatimReaction: "(JSON parse failed)",
      painPoints: [],
      positives: [],
      trustImpact: "unchanged",
      internalMonologue: text.slice(0, 500),
    };
  }
}
