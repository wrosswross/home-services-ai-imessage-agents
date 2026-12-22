// runHomeownerAgent - homeowner_dm intake / unattributed concierge loop.
//
// homeowner_dm is intake-only until attribution. Once a provider is
// linked, the attributed customer surface is customer_group (shared room).
// Do not treat this mode as the long-lived customer thread.
//
// Caching strategy:
//   - system[0]: HOMEOWNER_STATIC_PROMPT, cache_control: ephemeral
//   - system[1]: per-turn dynamic context - no cache_control
//
// History is scoped to the active ConversationNeed (one per trade topic).
// Tool calls are collected and returned so the inbound turn can persist
// them in comms.messages.tool_calls for proper history reconstruction.

import type Anthropic from "@anthropic-ai/sdk";

import { checkCustomerText } from "@/lib/gateway/content-guard";

import { CLAUDE_HAIKU } from "@/lib/claude";
import { ctxStore } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { composeTools } from "@/lib/tools/compose";
import type { Ctx } from "@/lib/resolver";

import { loadConversationHistory } from "@/agents/shared/history";
import {
  runAgentLoop,
  type AgentLoopResult,
  type TapbackFn,
} from "@/agents/shared/run-loop";
import type { AkTool } from "@/agents/shared/tools-adapter";

import {
  HOMEOWNER_STATIC_PROMPT,
  buildHomeownerDynamicContext,
} from "./system-prompt";
import { buildAgentBriefing } from "@/lib/context/agent-briefing";
import { buildProviderAboutBlock } from "@/lib/provider/provider-about";
import { loadCustomerPreferredLanguage } from "@/lib/locale/preferred-language";
import { defaultTimezoneForState } from "@/lib/scheduling/timezone";
import {
  limitReplyEmoji,
  recentVillageRepliesFromHistory,
} from "@/lib/presence/emoji-limit";

const HISTORY_LIMIT = 12;

export async function runHomeownerAgent(
  ctx: Ctx,
  body: string,
  options?: { onTapback?: TapbackFn },
): Promise<AgentLoopResult> {
  return ctxStore.run(ctx, async () => {
    const [convContext, actor, activeNeed] = await Promise.all([
      prisma.conversationContext.findUnique({
        where: { conversationId: ctx.conversationId },
        select: { collectedFacts: true, activeNeed: true },
      }),
      prisma.actor.findUnique({
        where: { id: ctx.actorId },
        select: {
          firstName: true,
          lastName: true,
          zip: true,
          phoneE164: true,
          email: true,
        },
      }),
      prisma.conversationNeed.findFirst({
        where: { conversationId: ctx.conversationId, status: { not: "closed" } },
        orderBy: { createdAt: "desc" },
        select: { id: true, createdAt: true, category: true, status: true },
      }),
    ]);

    const historySince = activeNeed
      ? new Date(activeNeed.createdAt.getTime() - 3 * 60 * 1000)
      : undefined;

    const history = await loadConversationHistory(
      ctx.conversationId,
      HISTORY_LIMIT,
      { since: historySince },
    );

    let linkedProviderName: string | null = null;
    const conv = await prisma.$queryRaw<Array<{ linked_provider_profile_id: string | null }>>`
      SELECT linked_provider_profile_id FROM comms.conversations WHERE id = ${ctx.conversationId}::uuid LIMIT 1
    `;
    const linkedId = conv[0]?.linked_provider_profile_id;
    if (linkedId) {
      const pp = await prisma.$queryRaw<Array<{ business_name: string | null }>>`
        SELECT business_name FROM public.provider_profiles WHERE id = ${linkedId}::uuid LIMIT 1
      `;
      linkedProviderName = pp[0]?.business_name ?? null;
    }
    const providerAbout = linkedId ? await buildProviderAboutBlock(linkedId) : null;

    const dynamicContext = buildHomeownerDynamicContext(
      ctx,
      actor,
      convContext
        ? {
            activeNeed: convContext.activeNeed,
            collectedFacts: convContext.collectedFacts as Record<string, unknown> | null,
          }
        : null,
      ctx.channel,
      {
        linkedProviderName,
        providerAbout,
        schedulingClock: {
          now: new Date(),
          timezone: defaultTimezoneForState(null),
        },
        preferredLanguage: await loadCustomerPreferredLanguage(
          ctx.tenantId,
          ctx.actorId,
          ctx.conversationId,
        ),
        tapbacks: Boolean(options?.onTapback),
      },
    );

    // Shared dossier: same briefing the provider agent sees for this customer,
    // so both sides know what already happened and what was promised.
    // Prefer the linked provider over the conversation tenant: on a shared
    // homeowner DM the tenant is the house, which would hide provider-scoped data.
    const briefing = await buildAgentBriefing({
      tenantId: linkedId ?? ctx.tenantId,
      customerActorId: ctx.actorId,
      customerName: actor?.firstName ?? null,
      phoneE164: actor?.phoneE164 ?? null,
      email: actor?.email ?? null,
      conversationId: ctx.conversationId,
      perspective: "homeowner",
      activeProviderName: linkedProviderName,
    });

    const systemBlocks: Anthropic.TextBlockParam[] = [
      { type: "text", text: HOMEOWNER_STATIC_PROMPT, cache_control: { type: "ephemeral" } },
      { type: "text", text: briefing ? `${dynamicContext}\n\n${briefing}` : dynamicContext },
    ];

    const tools = composeTools(ctx.mode, null, ctx.role);

    const result = await runAgentLoop({
      // Internal wording gets one rewrite before it is sent.
      contentGuard: checkCustomerText,
      // A reply still flagged goes on to the gateway, which holds it.
      guardFallback: null,
      ctx,
      system: systemBlocks,
      tools: tools as AkTool[],
      body,
      history,
      model: CLAUDE_HAIKU,
      agentName: "homeowner_agent",
      maxIterFallback:
        "I'm still working on finding the best answer for you. Try again in a moment.",
      onTapback: options?.onTapback,
      replyWithRecordOnlyTools: true,
    });
    if (!result.text) return result;
    return {
      ...result,
      text: limitReplyEmoji(result.text, {
        recentVillageReplies: recentVillageRepliesFromHistory(history),
      }).text,
    };
  });
}
