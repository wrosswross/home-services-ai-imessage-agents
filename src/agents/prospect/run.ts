// runProspectAgent - text-first provider onboarding.
//
// Runs for a cold provider on the shared line after the onboarding pitch. Tools
// are bound to their signup draft (no tenant exists yet).

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { isAcknowledgmentOnly } from "@/lib/first-session/acknowledgment";
import { ctxStore } from "@/lib/context";
import {
  isDeliverableReply,
  prospectFallbackReply,
} from "@/lib/first-session/fallback";
import { getFirstSessionEntry } from "@/lib/first-session/state";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";
import { buildProspectTools } from "@/lib/tools/prospect/prospect-tools";

import { loadConversationHistory } from "@/agents/shared/history";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
} from "@/agents/shared/run-loop";

import {
  PROSPECT_STATIC_PROMPT,
  buildProspectDynamicContext,
} from "./system-prompt";

const HISTORY_LIMIT = 20;

export async function runProspectAgent(
  ctx: Ctx,
  body: string,
  draftId: string,
  options?: { onTapback?: TapbackFn },
): Promise<AgentLoopResult> {
  return ctxStore.run(ctx, async () => {
    const [
      history,
      draft,
      sampleQuoteCount,
      customerCount,
      routePlanCount,
      entry,
    ] = await Promise.all([
      loadConversationHistory(ctx.conversationId, HISTORY_LIMIT),
      prisma.providerSignupDraft.findUniqueOrThrow({ where: { id: draftId } }),
      prisma.prospectSampleQuote.count({ where: { draftId } }),
      prisma.prospectCustomer.count({ where: { draftId } }),
      prisma.prospectRoutePlan.count({ where: { draftId } }),
      getFirstSessionEntry(ctx.conversationId),
    ]);

    const systemBlocks: Anthropic.TextBlockParam[] = [
      {
        type: "text",
        text: PROSPECT_STATIC_PROMPT,
        cache_control: { type: "ephemeral" },
      },
      {
        type: "text",
        text: buildProspectDynamicContext(
          ctx.channel,
          draft,
          { sampleQuoteCount, customerCount, routePlanCount },
          { entry, tapbacks: Boolean(options?.onTapback) },
        ),
      },
    ];

    const result = await runAgentLoop({
      ctx,
      system: systemBlocks,
      tools: buildProspectTools(draftId),
      body,
      history,
      model: CLAUDE_MAIN_AGENT,
      agentName: "prospect_agent",
      maxIterFallback: "Give me one second, then text me that again.",
      onTapback: options?.onTapback,
      replyWithRecordOnlyTools: true,
    });
    if (isDeliverableReply(result.text)) return result;
    // "Ok kool", "Awesome 😎": nothing to answer, so silence (or a tapback) is
    // the right reply, not "Sorry, I didn't quite catch that."
    if (isAcknowledgmentOnly(body)) return { ...result, text: null };

    // A prospect is mid-signup: never leave them on read. Re-read the draft
    // so a detail the agent just saved isn't asked for again.
    const latest =
      (await prisma.providerSignupDraft.findUnique({ where: { id: draftId } })) ??
      draft;
    logger.warn("prospect_agent.empty_reply", {
      conversationId: ctx.conversationId,
      toolCalls: result.toolCalls.map((call) => call.name),
    });
    return { ...result, text: prospectFallbackReply(latest, entry) };
  });
}
