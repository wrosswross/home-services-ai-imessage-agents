// runWaitlistAgent - Village waitlist welcome inbox agent loop.
//
// Thin wrapper around runAgentLoop with a waitlist-specific system prompt and
// no tools. Used when ctx.isWaitlist is true (replies to the waitlist welcome
// email from not-yet-onboarded providers). It previews the product and sets
// expectations; it does not act as the homeowner concierge.

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { ctxStore } from "@/lib/context";
import type { Ctx } from "@/lib/resolver";

import { loadConversationHistory } from "@/agents/shared/history";
import { runAgentLoop, type AgentLoopResult } from "@/agents/shared/run-loop";
import type { AkTool } from "@/agents/shared/tools-adapter";

import {
  WAITLIST_STATIC_PROMPT,
  buildWaitlistDynamicContext,
} from "./system-prompt";

const HISTORY_LIMIT = 12;

export async function runWaitlistAgent(
  ctx: Ctx,
  body: string,
): Promise<AgentLoopResult> {
  return ctxStore.run(ctx, async () => {
    const history = await loadConversationHistory(
      ctx.conversationId,
      HISTORY_LIMIT,
    );

    const systemBlocks: Anthropic.TextBlockParam[] = [
      {
        type: "text",
        text: WAITLIST_STATIC_PROMPT,
        cache_control: { type: "ephemeral" },
      },
      { type: "text", text: buildWaitlistDynamicContext(ctx.channel) },
    ];

    // No tools: the waitlist agent only previews the product and answers
    // questions. It has no tenant data and must not look anything up.
    const tools: AkTool[] = [];

    return runAgentLoop({
      ctx,
      system: systemBlocks,
      tools,
      body,
      history,
      model: CLAUDE_MAIN_AGENT,
      agentName: "waitlist_agent",
      maxIterFallback:
        "Thanks for the note! The Village team will follow up shortly.",
    });
  });
}
