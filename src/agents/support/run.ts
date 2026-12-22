// runSupportAgent - Village support inbox agent loop.
//
// Thin wrapper around runAgentLoop with a support-specific system prompt and
// a limited subset of homeowner tools. Used when ctx.isSupport is true.

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { ctxStore } from "@/lib/context";
import type { Ctx } from "@/lib/resolver";

import { loadConversationHistory } from "@/agents/shared/history";
import { runAgentLoop, type AgentLoopResult } from "@/agents/shared/run-loop";
import type { AkTool } from "@/agents/shared/tools-adapter";

import { webResearch } from "@/lib/tools/homeowner/web-research";
import { findLocalPros } from "@/lib/tools/homeowner/find-local-pros";
import { recordTaskFact } from "@/lib/tools/homeowner/record-task-fact";
import { recordIdentity } from "@/lib/tools/homeowner/record-identity";

import {
  SUPPORT_STATIC_PROMPT,
  buildSupportDynamicContext,
} from "./system-prompt";

const HISTORY_LIMIT = 12;

export async function runSupportAgent(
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
        text: SUPPORT_STATIC_PROMPT,
        cache_control: { type: "ephemeral" },
      },
      { type: "text", text: buildSupportDynamicContext(ctx.channel) },
    ];

    const tools = [
      webResearch,
      findLocalPros,
      recordTaskFact,
      recordIdentity,
    ];

    return runAgentLoop({
      ctx,
      system: systemBlocks,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_MAIN_AGENT,
      agentName: "support_agent",
      maxIterFallback:
        "I'm still working on an answer. Try again in a moment.",
    });
  });
}
