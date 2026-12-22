// runCrewAgent - agent for crew_dm conversations (1:1 with a crew member).
//
// The crew member's tenant is ctx.tenantId (guaranteed by the resolver's crew
// safety checks). Tools: schedule reads + mark_job_status, scoped to jobs
// assigned to this member via public.crew_dispatches.

import { CLAUDE_HAIKU } from "@/lib/claude";
import { ctxStore } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";
import { composeTools } from "@/lib/tools/compose";
import { runWithInboundTransportId } from "@/lib/tools/inbound-transport";
import type { Ctx } from "@/lib/resolver";

import { loadConversationHistory } from "@/agents/shared/history";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
} from "@/agents/shared/run-loop";
import { withTapbackPrompt } from "@/agents/shared/tapback-prompt";
import type { AkTool } from "@/agents/shared/tools-adapter";

import { buildCrewSystemPrompt } from "./system-prompt";

export async function runCrewAgent(
  ctx: Ctx,
  body: string,
  options?: { inboundTransportMessageId?: string; onTapback?: TapbackFn },
): Promise<AgentLoopResult> {
  const inboundId = options?.inboundTransportMessageId?.trim();
  const run = () => ctxStore.run(ctx, async () => {
    const [history, snapshot, crewPayVisibility] = await Promise.all([
      loadConversationHistory(ctx.conversationId, 20),
      providerData.getProviderSnapshot(ctx.tenantId),
      providerData.getCrewPayVisibility(ctx.tenantId),
    ]);

    const system = withTapbackPrompt(
      buildCrewSystemPrompt(ctx, snapshot, ctx.channel, crewPayVisibility),
      { enabled: ctx.channel === "sms" && Boolean(options?.onTapback) },
    );
    // Tools themselves strip job totals when visibility forbids them
    // (get_today_schedule + getCrewPayVisibility). Compose must not grant
    // revenue/margin tools to crew_dm.
    const tools = composeTools("crew_dm", null, ctx.role);

    return runAgentLoop({
      ctx,
      system,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_HAIKU,
      agentName: "crew_agent",
      maxIterFallback: "Thanks, I'll pass that along to your provider.",
      onTapback: options?.onTapback,
    });
  });
  return inboundId ? runWithInboundTransportId(inboundId, run) : run();
}
