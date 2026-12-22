// runTeamGroupAgent - agent for team_group conversations.
//
// Operational status lines and anything that is not a social crumb
// reach the agent. Crew does not have to say "Village". The agent may
// reply SILENT when there is nothing to do.

import { ctxStore } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import * as providerData from "@/lib/provider/provider-data";
import { composeTools } from "@/lib/tools/compose";
import { runWithInboundTransportId } from "@/lib/tools/inbound-transport";
import type { Ctx } from "@/lib/resolver";

import {
  detectGroupCommand,
  type GroupHistoryMessage,
} from "@/lib/group/classifier";
import { isTeamGroupOperationalMessage } from "@/lib/group/team-operational";
import {
  shouldSkipGroupAgent,
  stripAgentSilentReply,
} from "@/lib/group/quiet-allowlist";
import { loadConversationHistory } from "@/agents/shared/history";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
} from "@/agents/shared/run-loop";
import { withTapbackPrompt } from "@/agents/shared/tapback-prompt";
import type { AkTool } from "@/agents/shared/tools-adapter";
import { buildTeamGroupSystemPrompt } from "./system-prompt";
import { CLAUDE_HAIKU } from "@/lib/claude";

export type TeamGroupAgentContext = {
  senderPhone: string;
  participants: Array<{ identifier?: string; name?: string | null }>;
  groupId: string;
  inboundTransportMessageId?: string;
  /** iMessage group: send a tapback the agent asks for (policy permitting). */
  onTapback?: TapbackFn;
};

const QUIET_KEY = "__group_quiet";

async function getQuietMode(conversationId: string): Promise<boolean> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (ctx?.collectedFacts ?? {}) as Record<string, unknown>;
  return facts[QUIET_KEY] === true;
}

async function setQuietMode(conversationId: string, quiet: boolean): Promise<void> {
  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = ((existing?.collectedFacts ?? {}) as Record<string, unknown>);
  const updated = { ...facts, [QUIET_KEY]: quiet };

  if (existing) {
    await prisma.conversationContext.update({
      where: { conversationId },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      data: { collectedFacts: updated as any },
    });
  } else {
    await prisma.conversationContext.create({
      data: {
        conversationId,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        collectedFacts: updated as any,
        pendingAsks: [],
      },
    });
  }
}

function buildGroupHistory(
  history: ReturnType<typeof Array.prototype.map>,
): GroupHistoryMessage[] {
  return (history as Array<{ role: string; content: unknown }>)
    .filter((m) => typeof m.content === "string")
    .map((m) => ({
      role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
      content: m.content as string,
      createdAt: new Date(),
    }));
}

export async function runTeamGroupAgent(
  ctx: Ctx,
  body: string,
  groupCtx: TeamGroupAgentContext,
): Promise<AgentLoopResult> {
  const inboundId = groupCtx.inboundTransportMessageId?.trim();
  const run = () => ctxStore.run(ctx, async () => {
    const [history, quietMode, snapshot, crewPayVisibility] = await Promise.all([
      loadConversationHistory(ctx.conversationId, 20),
      getQuietMode(ctx.conversationId),
      providerData.getProviderSnapshot(ctx.tenantId),
      providerData.getCrewPayVisibility(ctx.tenantId),
    ]);

    // 1. Quiet mode check - before classifier.
    if (quietMode) {
      const cmd = detectGroupCommand(body);
      if (cmd === "come_back") {
        await setQuietMode(ctx.conversationId, false);
        return { text: "back. ready when you need me.", toolCalls: [] };
      }
      return { text: null, toolCalls: [] };
    }

    // 2. Quiet/come-back commands when NOT in quiet mode.
    const cmd = detectGroupCommand(body);
    if (cmd === "quiet") {
      await setQuietMode(ctx.conversationId, true);
      return {
        text: "got it, going quiet. text 'village come back' to bring me back.",
        toolCalls: [],
      };
    }
    if (cmd === "come_back") {
      return { text: "I'm already here. Let me know what you need.", toolCalls: [] };
    }

    const recent = buildGroupHistory(history);
    const isOperationalMessage = isTeamGroupOperationalMessage(body);
    if (!isOperationalMessage && shouldSkipGroupAgent(body, recent)) {
      logger.info("team_group.allowlist_skip", {
        conversationId: ctx.conversationId,
        role: ctx.role,
      });
      return { text: null, toolCalls: [] };
    }

    logger.info("team_group.speak", {
      conversationId: ctx.conversationId,
      reason: isOperationalMessage
        ? "team_group_operational_message"
        : "group_agent_default",
    });

    // 4. Run the full agent loop.
    // Tools strip job totals when crewPayVisibility forbids them; prompt mirrors.
    const system = withTapbackPrompt(
      buildTeamGroupSystemPrompt(ctx, snapshot, false, ctx.channel, crewPayVisibility),
      { enabled: ctx.channel === "sms" && Boolean(groupCtx.onTapback), group: true },
    );
    const tools = composeTools(ctx.mode, null, ctx.role);

    const result = await runAgentLoop({
      ctx,
      system,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_HAIKU,
      agentName: "team_group_agent",
      maxIterFallback: "Let me get back to you on that.",
      onTapback: groupCtx.onTapback,
    });
    return { ...result, text: stripAgentSilentReply(result.text) };
  });
  return inboundId ? runWithInboundTransportId(inboundId, run) : run();
}
