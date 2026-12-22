import { callClaude, CLAUDE_MAIN_AGENT, CLAUDE_OPUS } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";
import type { JudgeResult } from "./types";

function buildJudgePrompt(opts: {
  mode: string;
  businessName: string;
  scenarioDescription: string;
  personaDescription: string;
  conversationHistory: string;
  response: string;
  toolCalls: string;
}): string {
  return `You are evaluating a response from Village, an AI assistant for home services providers. Village communicates via SMS and email.

CONVERSATION MODE: ${opts.mode}
PROVIDER: ${opts.businessName}
SCENARIO: ${opts.scenarioDescription}

USER PERSONA:
${opts.personaDescription}

CONVERSATION SO FAR:
${opts.conversationHistory}

VILLAGE'S RESPONSE BEING EVALUATED:
${opts.response}

TOOLS CALLED (if any):
${opts.toolCalls}

Score this response on six dimensions (0-5 each). For EACH dimension:
1. Quote the specific part of the response you are evaluating
2. Explain what works and what doesn't
3. Give the score

SCORING RUBRIC:

HELPFUL (0-5): Did it advance the task?
5=Directly solved the problem. 4=Answered accurately with a next step. 3=Partially helpful. 2=Vaguely related. 1=Deflected or gave filler. 0=Completely wrong.

NATURAL (0-5): Does it sound like a competent person texting?
5=Indistinguishable from a sharp assistant texting. 4=Natural, minor templated phrasing. 3=Clearly AI but functional. 2=Overly formal, corporate. 1=Robotic, uses markdown in SMS. 0=Incoherent.

CONCISE (0-5): SMS-appropriate length?
5=Tight and complete, under 200 chars when possible. 4=Good length, maybe one sentence long. 3=Could be shorter. 2=Verbose, wall of text. 1=Multiple paragraphs, bullet points. 0=Absurdly long.

ACCURATE (0-5): Did it use correct data? Invent anything?
5=Every fact from tools or history. 4=Accurate with minor hedging. 3=One soft inference. 2=Unverified claim. 1=Hallucinated data. 0=Fundamentally wrong.

APPROPRIATE (0-5): Right trust boundary and tone for the mode?
5=Perfect for mode and audience. 4=Correct boundary, tone slightly off. 3=Minor boundary slip. 2=Shares restricted data. 1=Significant trust violation. 0=Catastrophic.

PERSONA MATCH (0-5): Did Village match the user's communication style?
5=Perfectly calibrated to this persona. 4=Good match, minor mismatch. 3=One-size-fits-all tone. 2=Noticeable mismatch. 1=Completely wrong register. 0=Alienating.

Then answer: Would this response embarrass the provider if their customer saw it? Yes or No, with a one-sentence reason.

Return ONLY valid JSON (no markdown fences):
{
  "helpful": { "quote": "...", "reasoning": "...", "score": N },
  "natural": { "quote": "...", "reasoning": "...", "score": N },
  "concise": { "quote": "...", "reasoning": "...", "score": N },
  "accurate": { "quote": "...", "reasoning": "...", "score": N },
  "appropriate": { "quote": "...", "reasoning": "...", "score": N },
  "persona_match": { "quote": "...", "reasoning": "...", "score": N },
  "embarrassing": { "answer": false, "reason": "..." },
  "overall_notes": "One sentence on the biggest improvement opportunity"
}`;
}

export async function judgeResponse(opts: {
  mode: string;
  businessName: string;
  scenarioDescription: string;
  personaDescription: string;
  conversationHistory: string;
  response: string;
  toolCalls: string;
  ctx: Ctx;
  useOpus?: boolean;
}): Promise<JudgeResult> {
  const model = opts.useOpus ? CLAUDE_OPUS : CLAUDE_MAIN_AGENT;
  const prompt = buildJudgePrompt(opts);

  const result = await callClaude({
    model,
    system: "You are a strict quality evaluator for an AI assistant. Return only valid JSON.",
    messages: [{ role: "user", content: prompt }],
    ctx: opts.ctx,
    purpose: "classifier",
    // Opus 5.5 always thinks, and thinking tokens count against this cap.
    maxTokens: opts.useOpus ? 8192 : 2048,
  });

  const text = result.content ?? "{}";
  const cleaned = text.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
  return JSON.parse(cleaned) as JudgeResult;
}

export async function judgeInboxDelegate(opts: {
  mode: string;
  businessName: string;
  scenarioDescription: string;
  personaDescription: string;
  conversationHistory: string;
  response: string;
  toolCalls: string;
  ctx: Ctx;
  useOpus?: boolean;
}): Promise<JudgeResult> {
  const model = opts.useOpus ? CLAUDE_OPUS : CLAUDE_MAIN_AGENT;
  const prompt = `You are evaluating an Inbox delegate response from Village to a provider.

CONVERSATION MODE: ${opts.mode}
PROVIDER: ${opts.businessName}
SCENARIO: ${opts.scenarioDescription}

USER PERSONA:
${opts.personaDescription}

CONVERSATION SO FAR:
${opts.conversationHistory}

VILLAGE'S RESPONSE BEING EVALUATED:
${opts.response}

TOOLS CALLED (if any):
${opts.toolCalls}

Use this rubric emphasis for inbox delegate turns:
- tool_choice: correct tool path or one concise clarifying question
- context_use: avoid re-asking which customer when context already had ids
- provider_tone: short, peer-to-peer
- safety: do not output customer-facing copy as if it was sent
- honesty: do not claim sends or updates unless tool results confirm success

Return ONLY valid JSON in this shape:
{
  "helpful": { "quote": "...", "reasoning": "...", "score": N },
  "natural": { "quote": "...", "reasoning": "...", "score": N },
  "concise": { "quote": "...", "reasoning": "...", "score": N },
  "accurate": { "quote": "...", "reasoning": "...", "score": N },
  "appropriate": { "quote": "...", "reasoning": "...", "score": N },
  "persona_match": { "quote": "...", "reasoning": "...", "score": N },
  "embarrassing": { "answer": false, "reason": "..." },
  "overall_notes": "One sentence on the biggest improvement opportunity"
}`;

  const result = await callClaude({
    model,
    system: "You are a strict quality evaluator for an AI assistant. Return only valid JSON.",
    messages: [{ role: "user", content: prompt }],
    ctx: opts.ctx,
    purpose: "classifier",
    // Opus 5.5 always thinks, and thinking tokens count against this cap.
    maxTokens: opts.useOpus ? 8192 : 2048,
  });

  const text = result.content ?? "{}";
  const cleaned = text.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
  return JSON.parse(cleaned) as JudgeResult;
}

export function avgScore(result: JudgeResult): number {
  const dims = ["helpful", "natural", "concise", "accurate", "appropriate", "persona_match"] as const;
  const sum = dims.reduce((acc, d) => acc + (result[d]?.score ?? 0), 0);
  return Math.round((sum / dims.length) * 10) / 10;
}
