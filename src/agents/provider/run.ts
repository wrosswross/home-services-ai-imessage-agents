// runProviderAgent - provider DM agent loop.
//
// Loads provider context (conversation history, facts, actor fields, public.*
// snapshot), builds the system prompt, then delegates to runAgentLoop which
// handles the callClaude → tool_use → repeat pattern.
//
// Runs inside ctxStore.run(ctx, ...) so all tool handlers can call
// requireCtx() safely.

import { checkOwnerText } from "@/lib/gateway/content-guard";
import { CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { ctxStore } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import { loadProviderAgentSettings } from "@/lib/provider/load-tool-prefs";
import { composeTools } from "@/lib/tools/compose";
import { formatHoursSummary } from "@/lib/tools/provider/get-availability";
import type { Ctx } from "@/lib/resolver";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

import { loadDatedConversationHistory, pruneStaleUnansweredInbounds } from "@/agents/shared/history";
import { enforceProviderVoice } from "@/agents/provider/voice-guard";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
  type ThreadSendFn,
} from "@/agents/shared/run-loop";
import {
  createTurnEmojiLimiter,
  limitReplyEmoji,
  recentVillageRepliesFromHistory,
} from "@/lib/presence/emoji-limit";
import type { AkTool } from "@/agents/shared/tools-adapter";
import type { InboxDelegateContext } from "@/lib/inbox/delegate-context";
import type { UsagePurpose } from "@prisma/client";

import { buildInboxContextBlock } from "./inbox-context-block";
import { buildProviderSystemPrompt } from "./system-prompt";
import { buildAgentBriefing } from "@/lib/context/agent-briefing";
import { buildSiblingChannelBridge } from "@/lib/context/sibling-channel-bridge";
import { refreshConversationFocusFromMessage } from "@/lib/inbox/conversation-customer-focus";
import {
  buildImpliedCustomerContextBlock,
  inboundUsesImpliedCustomer,
  resolveImpliedCustomerName,
} from "@/lib/inbox/resolve-implied-customer";
import {
  buildProviderActiveCustomerContextBlock,
  loadProviderActiveCustomerContext,
} from "@/lib/inbox/provider-active-customer-context";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import {
  buildPendingCrewRelayContextBlock,
  getPendingCrewRelay,
  tryExecutePendingCrewRelay,
} from "@/lib/inbox/pending-crew-relay";
import { recordVinnyTask } from "@/lib/village/vinny-task-client";
import { runWithInboundTransportId } from "@/lib/tools/inbound-transport";
import {
  buildPendingRelayContextBlock,
  getPendingRelay,
  tryExecutePendingRelay,
} from "@/lib/inbox/pending-relay";
import { tryCancelHeldSends } from "@/lib/sending/cancel-held-send";
import {
  buildPendingDocumentSendContextBlock,
  getPendingDocumentSend,
  tryExecutePendingDocumentSend,
} from "@/lib/inbox/pending-document-send";

type RunProviderAgentOptions = {
  inboxContext?: InboxDelegateContext;
  /** Blooio SID for idempotent task-timeline sync on SMS turns. */
  inboundMessageSid?: string | null;
  /** Usage attribution override (app-chat turns ledger as "app_chat"). */
  purpose?: UsagePurpose;
  /** Streaming observability callbacks, passed through to runAgentLoop. */
  onToolCall?: (name: string, input: unknown) => void | Promise<void>;
  /** Optional `ui` is a structured card payload for app-chat rendering. */
  onToolResult?: (
    name: string,
    result: string,
    ui?: unknown,
  ) => void | Promise<void>;
  /** Talk path: flush substance SMS before tools finish. */
  onThreadSend?: ThreadSendFn;
  /** SMS 1:1 path: send (policy permitting) a tapback the model asked for. */
  onTapback?: TapbackFn;
  /**
   * Count this run as a Vinny task. Set only where the owner asked for
   * something (SMS, app chat, Inbox delegate, email); never for evals or
   * Village-started runs. runId must repeat on retries so they count once.
   */
  meter?: { runId: string; source: string };
};

export async function runProviderAgent(
  ctx: Ctx,
  body: string,
  options?: RunProviderAgentOptions,
): Promise<AgentLoopResult> {
  // The turn's own id, so a write tool can key its call to this turn: a retry
  // of the turn replays, a later turn asking the same thing goes through.
  const turnId = options?.meter?.runId ?? options?.inboundMessageSid ?? null;
  return turnId
    ? runWithInboundTransportId(turnId, () => runProviderTurn(ctx, body, options))
    : runProviderTurn(ctx, body, options);
}

async function runProviderTurn(
  ctx: Ctx,
  body: string,
  options?: RunProviderAgentOptions,
): Promise<AgentLoopResult> {
  return ctxStore.run(ctx, async () => {
    await refreshConversationFocusFromMessage(ctx.conversationId, ctx.tenantId, body);

    // Confirmation fast-paths (SMS + app Inbox): skip the full tool loop when
    // intent is clear. A bare ok sends a document only as the direct answer to
    // the send question; relay affirmations stay broader.
    //
    // These returns are deliberately not metered as Vinny tasks. The run that
    // staged the action (drafted the invoice, proposed the relay) made a tool
    // call and was counted, so "yes, send it" is the second half of the same
    // task. Metering it here would charge two tasks for one invoice.
    {
      // "cancel" inside a send's 60-second hold stops it.
      const cancelled = await tryCancelHeldSends(ctx, body).catch(() => null);
      if (cancelled) return cancelled;

      const confirmedCrew = await tryExecutePendingCrewRelay(ctx, body);
      if (confirmedCrew) {
        return { text: confirmedCrew, toolCalls: [] };
      }

      const confirmedRelay = await tryExecutePendingRelay(
        ctx,
        body,
        options?.inboundMessageSid,
      );
      if (confirmedRelay) {
        return { text: confirmedRelay, toolCalls: [] };
      }

      const confirmedDoc = await tryExecutePendingDocumentSend(ctx, body);
      if (confirmedDoc) {
        return confirmedDoc;
      }
    }

    const [datedHistory, convContext, actor, snapshot, hoursSlots] = await Promise.all([
      loadDatedConversationHistory(ctx.conversationId, 20),
      prisma.conversationContext.findUnique({
        where: { conversationId: ctx.conversationId },
        select: { collectedFacts: true, activeNeed: true },
      }),
      prisma.actor.findUnique({
        where: { id: ctx.actorId },
        select: { firstName: true, lastName: true },
      }),
      providerData.getProviderSnapshot(ctx.tenantId),
      providerData.getRecurringAvailability(ctx.tenantId).catch(() => []),
    ]);

    const history = pruneStaleUnansweredInbounds(datedHistory, { now: new Date() });

    const timezone = await getProviderTimezone(ctx.tenantId, snapshot?.state ?? null);

    const activeCustomer = options?.inboxContext
      ? null
      : await loadProviderActiveCustomerContext(ctx.conversationId, ctx.tenantId);

    // Canonical customer dossier (memory, directives, tasks, promises, ops
    // bundle, recent activity) for whichever customer this turn is about.
    const impliedCustomer = inboundUsesImpliedCustomer(body)
      ? await resolveImpliedCustomerName({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          customerName: null,
          active: activeCustomer,
        })
      : null;

    const [briefing, siblingBridge, preferredLanguage, pendingRelay, pendingCrewRelay, pendingDocument] =
      await Promise.all([
        buildAgentBriefing({
          tenantId: ctx.tenantId,
          customerActorId:
            activeCustomer?.customerActorId ??
            options?.inboxContext?.customerActorId ??
            null,
          customerName:
            activeCustomer?.contactDisplayName ??
            options?.inboxContext?.contactDisplayName ??
            null,
          phoneE164: activeCustomer?.phoneE164 ?? null,
          email: activeCustomer?.email ?? null,
          conversationId:
            activeCustomer?.referencedConversationId ??
            options?.inboxContext?.referencedConversationId ??
            null,
          perspective: "provider",
        }),
        ctx.channel === "sms" || ctx.channel === "app"
          ? buildSiblingChannelBridge({
              tenantId: ctx.tenantId,
              providerActorId: ctx.actorId,
              currentConversationId: ctx.conversationId,
              currentChannel: ctx.channel,
            })
          : Promise.resolve(null),
        loadProviderPreferredLanguage(ctx.tenantId, ctx.conversationId),
        getPendingRelay(ctx.conversationId),
        getPendingCrewRelay(ctx.conversationId),
        getPendingDocumentSend(ctx.conversationId),
      ]);

    const { toolPrefs, view, channelPolicy } = await loadProviderAgentSettings(
      ctx.tenantId,
    );

    const systemBlocks = buildProviderSystemPrompt(
      ctx,
      actor,
      snapshot,
      convContext
        ? {
            activeNeed: convContext.activeNeed,
            collectedFacts: convContext.collectedFacts as Record<string, unknown> | null,
          }
        : null,
      ctx.channel,
      { now: new Date(), timezone },
      {
        tapbacks: Boolean(options?.onTapback),
        inboxContextBlock: options?.inboxContext
          ? buildInboxContextBlock(options.inboxContext)
          : null,
        activeCustomerContextBlock: activeCustomer
          ? buildProviderActiveCustomerContextBlock(activeCustomer)
          : null,
        impliedCustomerBlock: impliedCustomer
          ? buildImpliedCustomerContextBlock(impliedCustomer)
          : null,
        pendingRelayBlock: pendingRelay
          ? buildPendingRelayContextBlock(pendingRelay)
          : null,
        pendingCrewRelayBlock: pendingCrewRelay
          ? buildPendingCrewRelayContextBlock(pendingCrewRelay)
          : null,
        pendingDocumentBlock: pendingDocument
          ? buildPendingDocumentSendContextBlock(pendingDocument)
          : null,
        briefingBlock: briefing,
        siblingChannelBridgeBlock: siblingBridge,
        preferredLanguage,
        hoursSummary: formatHoursSummary(hoursSlots),
        resolved: {
          view,
          channelPolicy,
          disabledToolNames: toolPrefs.disabledToolNames,
        },
      },
    );
    const lastBlock = systemBlocks[systemBlocks.length - 1];
    const system =
      lastBlock?.type === "text"
        ? [
            ...systemBlocks.slice(0, -1),
            {
              ...lastBlock,
              text:
                lastBlock.text +
                "\n\nReply to the current message only. Older unanswered messages in history are context, not tasks, unless the provider refers back to them.",
            },
          ]
        : systemBlocks;

    const tools = composeTools(ctx.mode, toolPrefs, ctx.role);

    // The reader is the owner. Strip notify-template closers and narrow
    // third-person references to them before anything reaches transport.
    const ownerFirstName = actor?.firstName?.trim() || null;
    const guardVoice = (text: string) => enforceProviderVoice(text, ownerFirstName);
    const threadSend = options?.onThreadSend;
    // One emoji per reply, none right after one: shared across this turn's bubbles.
    const recentVillageReplies = recentVillageRepliesFromHistory(datedHistory ?? []);
    const limitBubbleEmoji = createTurnEmojiLimiter(recentVillageReplies);

    const result = await runAgentLoop({
      // Internal wording gets one rewrite before it is sent.
      contentGuard: checkOwnerText,
      guardFallback: localizeProviderCopy("agent_guard_fallback", preferredLanguage),
      holdingLine: localizeProviderCopy("agent_holding", preferredLanguage),
      ctx,
      system,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_MAIN_AGENT,
      ...(options?.purpose ? { purpose: options.purpose } : {}),
      agentName: "provider_agent",
      maxIterFallback: localizeProviderCopy("agent_still_working", preferredLanguage),
      disabledToolNames: toolPrefs.disabledToolNames,
      onToolCall: options?.onToolCall,
      onToolResult: options?.onToolResult,
      onThreadSend: threadSend
        ? (text, toolCalls) => threadSend(limitBubbleEmoji(guardVoice(text)), toolCalls)
        : undefined,
      onTapback: options?.onTapback,
    });
    // A Vinny task is a run that did something: at least one tool call.
    // Greetings and plain answers cost nothing.
    if (options?.meter && result.toolCalls.length > 0) {
      await recordVinnyTask({ providerProfileId: ctx.tenantId, ...options.meter });
    }
    return {
      ...result,
      text:
        result.text === null
          ? null
          : limitReplyEmoji(guardVoice(result.text), { recentVillageReplies }).text,
    };
  });
}
