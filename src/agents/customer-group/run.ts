// runCustomerGroupAgent - agent for customer_group conversations.
//
// customer_group is the attributed customer surface. homeowner_dm
// remains intake-only until attribution resolves into a shared room.
//
// Flow (4+2):
//   1. Quiet / come-back commands - handle without LLM.
//   2. Linked JobDay reschedule consent.
//   3. Thin quiet allowlist: skip only social crumbs with no work signal.
//   4. Run the agent. It may post, or reply SILENT.
// Provider messages are not special-cased. Customers do not @Village.

import { checkCustomerText } from "@/lib/gateway/content-guard";
import { isGroupMuted, setGroupMuted } from "@/lib/group/group-mute";
import { ctxStore } from "@/lib/context";
import { buildAgentBriefing } from "@/lib/context/agent-briefing";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import * as providerData from "@/lib/provider/provider-data";
import { composeTools } from "@/lib/tools/compose";
import { sendCalendarInvite } from "@/lib/tools/provider/send-calendar-invite";
import {
  isApprovalFresh,
  loadSchedulingApproval,
} from "@/lib/calendar/scheduling-approval";
import { blooioSendReaction } from "@/lib/channels/blooio/client";
import type { Ctx } from "@/lib/resolver";

import {
  detectGroupCommand,
  type GroupHistoryMessage,
} from "@/lib/group/classifier";
import {
  looksLikeThanks,
  shouldSkipGroupAgent,
  stripAgentSilentReply,
} from "@/lib/group/quiet-allowlist";
import { loadConversationHistory } from "@/agents/shared/history";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
  type ThreadSendFn,
} from "@/agents/shared/run-loop";
import { withTapbackPrompt } from "@/agents/shared/tapback-prompt";
import type { AkTool } from "@/agents/shared/tools-adapter";
import type { Tool } from "@inngest/agent-kit";
import { handleCustomerRescheduleConsent } from "@/lib/calendar/handle-reschedule-consent";
import { buildCustomerGroupSystemPrompt } from "./system-prompt";
import { CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { resolveTenantCustomerName } from "@/lib/identity/customer-name";

export type GroupAgentContext = {
  senderPhone: string;
  participants: Array<{ identifier?: string; name?: string | null }>;
  groupId: string;
  blooioMessageId?: string;
  /** Talk path: flush substance SMS before tools finish. */
  onThreadSend?: ThreadSendFn;
  /** iMessage group: send a tapback the agent asks for (policy permitting). */
  onTapback?: TapbackFn;
};

// One mute state with the group policy: reads and writes both the
// old collectedFacts flag and conversations.agent_muted_at.
const getQuietMode = (conversationId: string) => isGroupMuted(conversationId);
const setQuietMode = (conversationId: string, quiet: boolean) => setGroupMuted(conversationId, quiet);

// Safe as a count only because group turns now run under acquireGroupTurnLock.
// Concurrent customer_group runs used to both see zero outbounds and both
// prepend the first-touch greeting.
// Vinny introduces itself only when it speaks first in the group.
// Once the owner has written there, it is the owner's conversation: no intro.
async function isFirstTouch(conversationId: string, ownerActorIds: string[]): Promise<boolean> {
  const [outbound, ownerSpoke] = await Promise.all([
    prisma.message.count({ where: { conversationId, direction: "outbound" } }),
    ownerActorIds.length > 0
      ? prisma.message.count({
          where: { conversationId, direction: "inbound", authorActorId: { in: ownerActorIds } },
        })
      : Promise.resolve(0),
  ]);
  return outbound === 0 && ownerSpoke === 0;
}

/** One line. "This is Haul Away Co' assistant. Tobin is on this thread too." */
export function buildFirstTouchGreeting(businessName: string, ownerFirstName: string | null): string {
  const possessive = businessName.endsWith("s") ? `${businessName}'` : `${businessName}'s`;
  return ownerFirstName
    ? `This is ${possessive} assistant. ${ownerFirstName} is on this thread too.`
    : `This is ${possessive} assistant.`;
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

/**
 * Group tools, plus the booking write on a customer turn when the provider has
 * already approved a slot. Otherwise the customer saying "Friday at 1 works" to
 * a Friday-at-1 the provider approved cannot be locked in, and Village goes back
 * to the provider for a fourth yes. send_calendar_invite still
 * refuses any slot other than the approved one when the sender is not the
 * provider, so this cannot become a customer-driven booking path.
 */
async function composeGroupTools(ctx: Ctx): Promise<Tool.Any[]> {
  const tools = composeTools(ctx.mode, null, ctx.role);
  if (ctx.role === "provider") return tools;

  const approval = await loadSchedulingApproval(ctx.conversationId);
  if (!approval || !isApprovalFresh(approval)) return tools;

  return [...tools, sendCalendarInvite];
}

export async function runCustomerGroupAgent(
  ctx: Ctx,
  body: string,
  groupCtx: GroupAgentContext,
): Promise<AgentLoopResult> {
  return ctxStore.run(ctx, async () => {
    const customerActorId =
      ctx.role === "homeowner"
        ? ctx.actorId
        : (ctx.participants.find((p) => p.role === "homeowner")?.actorId ?? null);
    const storedCustomerName =
      ctx.participants.find((p) => p.actorId === customerActorId)?.name ?? null;
    const customerName =
      storedCustomerName ??
      (customerActorId
        ? await resolveTenantCustomerName({
            tenantId: ctx.tenantId,
            actorId: customerActorId,
          })
        : null);
    const attributedCtx: Ctx = Object.freeze({
      ...ctx,
      participants: Object.freeze(
        ctx.participants.map((participant) =>
          participant.actorId === customerActorId && customerName
            ? { ...participant, name: customerName }
            : participant,
        ),
      ),
    });

    const [history, quietMode, snapshot, timezone] = await Promise.all([
      loadConversationHistory(ctx.conversationId, 20, {
        participants: attributedCtx.participants,
      }),
      getQuietMode(ctx.conversationId),
      providerData.getProviderSnapshot(ctx.tenantId),
      getProviderTimezone(ctx.tenantId),
    ]);

    const businessName = snapshot?.businessName ?? "your provider";

    // 1. Quiet/come-back commands first so they never become reschedule consent.
    const cmd = detectGroupCommand(body);
    if (quietMode) {
      if (cmd === "come_back") {
        await setQuietMode(ctx.conversationId, false);
        return { text: "back. let me know what you need.", toolCalls: [] };
      }
    } else if (cmd === "quiet") {
      await setQuietMode(ctx.conversationId, true);
      return {
        text: "got it, going quiet. text 'village come back' to bring me back.",
        toolCalls: [],
      };
    } else if (cmd === "come_back") {
      return { text: "I'm already here. Let me know what you need.", toolCalls: [] };
    }

    // Linked JobDay consent runs before quiet skip and the general group agent.
    const consent = await handleCustomerRescheduleConsent(
      ctx,
      body,
      groupCtx.blooioMessageId,
    );
    if (consent) return consent;

    if (quietMode) {
      return { text: null, toolCalls: [] };
    }

    const recent = buildGroupHistory(history);

    if (shouldSkipGroupAgent(body, recent)) {
      logger.info("customer_group.allowlist_skip", {
        conversationId: ctx.conversationId,
        role: ctx.role,
      });
      if (looksLikeThanks(body)) {
        // Awaited: a bare promise freezes with the step once it returns.
        if (groupCtx.onTapback) {
          // Recorded and rate-limited like the agent's own tapbacks.
          await groupCtx.onTapback("love");
        } else if (groupCtx.blooioMessageId) {
          await blooioSendReaction(groupCtx.groupId, groupCtx.blooioMessageId, "like").catch(
            (err) => {
              logger.warn("customer_group.reaction_failed", { err: String(err) });
            },
          );
        }
      }
      return { text: null, toolCalls: [] };
    }

    // Independent reads on the reply path, so run them together: each one was
    // a sequential DB round trip before the model call.
    const ownerIds = attributedCtx.participants
      .filter((participant) => participant.role === "provider")
      .map((participant) => participant.actorId);
    const [firstTouch, briefing, tools] = await Promise.all([
      isFirstTouch(ctx.conversationId, ownerIds),
      buildAgentBriefing({
        tenantId: ctx.tenantId,
        customerActorId,
        customerName,
        conversationId: ctx.conversationId,
        perspective: "homeowner",
        activeProviderName: businessName,
      }),
      composeGroupTools(ctx),
    ]);
    const providerParticipant = attributedCtx.participants.find(
      (participant) => participant.role === "provider",
    );
    const providerInRoom = Boolean(providerParticipant);
    const providerFirstName =
      providerParticipant?.name?.trim().split(/\s+/).filter(Boolean)[0] ?? null;
    const system = withTapbackPrompt(
      buildCustomerGroupSystemPrompt(
        attributedCtx,
        snapshot,
        false,
        ctx.channel,
        briefing,
        { now: new Date(), timezone },
        { providerInRoom, providerFirstName },
      ),
      { enabled: ctx.channel === "sms" && Boolean(groupCtx.onTapback), group: true },
    );

    const result = await runAgentLoop({
      // Internal wording gets one rewrite before it is sent.
      contentGuard: checkCustomerText,
      // A reply still flagged goes on to the gateway, which holds it.
      guardFallback: null,
      ctx: attributedCtx,
      system,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_MAIN_AGENT,
      agentName: "customer_group_agent",
      maxIterFallback: "Let me get back to you on that.",
      onThreadSend: firstTouch ? undefined : groupCtx.onThreadSend,
      // Customers see every bubble: only the reply after tools goes out.
      flushBeforeTools: false,
      // No "On it." in front of a customer.
      holdingLine: null,
      onTapback: groupCtx.onTapback,
    });

    const text = stripAgentSilentReply(result.text);
    if (!text) {
      return { ...result, text: null };
    }

    if (firstTouch) {
      const greeting = buildFirstTouchGreeting(businessName, providerFirstName);
      return { ...result, text: `${greeting}\n\n${text}` };
    }

    return { ...result, text };
  });
}
