// runParentAgent - guardian-facing agent for parent_dm conversations.
//
// This agent reads data via scopedToProviderProfileId, not tenantId.
// The parent actor has a null tenantId. Every data fetch must use the scoped ID.
//
// Runs inside ctxStore.run(ctx, ...) so all tool handlers can call
// requireCtx() safely.

import { CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { ctxStore } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import * as parentData from "@/lib/parent/parent-data";
import { composeTools } from "@/lib/tools/compose";
import type { Ctx } from "@/lib/resolver";

import { loadConversationHistory } from "@/agents/shared/history";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
} from "@/agents/shared/run-loop";
import { withTapbackPrompt } from "@/agents/shared/tapback-prompt";
import type { AkTool } from "@/agents/shared/tools-adapter";

import { buildParentSystemPrompt } from "./system-prompt";

export async function runParentAgent(
  ctx: Ctx,
  body: string,
  options?: { onTapback?: TapbackFn },
): Promise<AgentLoopResult> {
  // Safety check: parent_dm requires scopedToProviderProfileId.
  const providerProfileId = ctx.scopedToProviderProfileId;
  if (!providerProfileId) {
    return {
      text: "I couldn't find a linked provider for your account. Please contact support.",
      toolCalls: [],
    };
  }

  return ctxStore.run(ctx, async () => {
    const [history, snapshot, link, actor, crewMembers] = await Promise.all([
      loadConversationHistory(ctx.conversationId, 20),
      parentData.getMinorProviderSnapshot(providerProfileId),
      prisma.providerParentLink.findFirst({
        where: { parentActorId: ctx.actorId, providerProfileId, active: true },
        select: { relationship: true },
      }),
      prisma.actor.findUnique({
        where: { id: ctx.actorId },
        select: { firstName: true, lastName: true },
      }),
      prisma.crewMember.findMany({
        where: { tenantId: providerProfileId },
        select: { actor: { select: { firstName: true, lastName: true } } },
        take: 5,
      }),
    ]);

    // The parent's child is typically a crew member at this business.
    // Use the crew member's name if available, to distinguish from the business owner.
    const minorName = crewMembers.length > 0
      ? crewMembers[0]?.actor?.firstName ?? null
      : null;

    const system = withTapbackPrompt(
      buildParentSystemPrompt(
        ctx,
        actor,
        snapshot,
        link?.relationship ?? null,
        ctx.channel,
        minorName,
      ),
      { enabled: ctx.channel === "sms" && Boolean(options?.onTapback) },
    );

    const tools = composeTools(ctx.mode, null, ctx.role);

    return runAgentLoop({
      ctx,
      system,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_MAIN_AGENT,
      agentName: "parent_agent",
      maxIterFallback: "Let me get back to you on that.",
      onTapback: options?.onTapback,
    });
  });
}
