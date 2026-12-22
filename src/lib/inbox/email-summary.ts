import type { ConversationMode, ParticipantRole } from "@prisma/client";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";
import { env } from "@/lib/env";

const SUMMARY_MAX_TOKENS = 240;
const SUMMARY_TTL_MS = 5 * 60 * 1000;

type SummaryCacheEntry = { text: string | null; expiresAt: number };
const summaryCache = new Map<string, SummaryCacheEntry>();

const SUMMARY_SYSTEM = `Summarize the newest email message for an inbox operator.
Return 1 to 2 short sentences with key decisions, requests, and constraints.
Do not include greetings, signatures, or quoted history.
Keep under 220 characters.
Plain text only.`;

type BuildSummaryCtxInput = {
  conversationId: string;
  tenantId: string;
  mode: ConversationMode;
  participantRole: ParticipantRole;
  participantActorId: string;
  participants: Array<{ actorId: string; role: ParticipantRole; name: string | null }>;
};

function buildSummaryCtx(input: BuildSummaryCtxInput): Ctx {
  return Object.freeze({
    conversationId: input.conversationId,
    mode: input.mode,
    channel: "email",
    tenantId: input.tenantId,
    actorId: input.participantActorId,
    role: input.participantRole,
    participants: Object.freeze(input.participants),
    scopedToProviderProfileId: null,
  });
}

export async function summarizeEmailBody(input: {
  messageId: string;
  subject: string | null;
  bodyPlain: string;
  ctx: BuildSummaryCtxInput;
}): Promise<string | null> {
  const trimmed = input.bodyPlain.trim();
  if (!env.ANTHROPIC_API_KEY || trimmed.length < 320) {
    return null;
  }

  const now = Date.now();
  const cached = summaryCache.get(input.messageId);
  if (cached && cached.expiresAt > now) {
    return cached.text;
  }

  try {
    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: SUMMARY_SYSTEM,
      messages: [
        {
          role: "user",
          content: `Subject: ${input.subject ?? "(none)"}\n\nEmail:\n${trimmed}`,
        },
      ],
      ctx: buildSummaryCtx(input.ctx),
      purpose: "classifier",
      maxTokens: SUMMARY_MAX_TOKENS,
    });
    const text = result.content?.trim() || null;
    summaryCache.set(input.messageId, { text, expiresAt: now + SUMMARY_TTL_MS });
    return text;
  } catch {
    summaryCache.set(input.messageId, { text: null, expiresAt: now + SUMMARY_TTL_MS });
    return null;
  }
}

