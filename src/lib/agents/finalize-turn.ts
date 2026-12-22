// finalizeTurn: one post-turn chokepoint for the continuity spine.
//
// All three pipelines (SMS process-inbound, email process-inbound-email, and
// in-app chat-turn) call this after an agent reply so conversation timestamps,
// Needs You task sync, commitment extraction, and memory extraction stay in
// lockstep. New conversation modes join the spine by default; only the
// exclusion list below opts a mode out of extracts.
//
// Exclusion allowlist (modes that do NOT emit memory/commitment extracts):
//   - crew_dm: operational crew chatter; attention is captured as inbox tasks,
//     not customer relationship memory.
//   - parent_dm: guardian/consent thread; not a provider-customer brain.
//   - team_group: internal team coordination; no customer relationship write.
//
// Included by default (not listed): homeowner_dm, provider_dm, customer_group.

import type { ConversationMode, ParticipantRole } from "@prisma/client";

import type { SerializedToolCall } from "@/agents/shared/run-loop";
import { inngest } from "@/lib/inngest";
import { queueLeadActivity, tracksLeads, type LeadActivityEventData } from "@/lib/leads/lead-activity";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { loadLinkedProviderProfileId } from "@/lib/tools/homeowner/provider-link";
import {
  FIRST_SESSION_META_LEAD_FACT_KEY,
  readFirstSessionMetaLead,
} from "@/lib/first-session/state";
import { syncProviderTurnToTask } from "@/lib/inbox/task-sync";
import { prisma } from "@/lib/prisma";

/** Modes that must not feed the continuity spine extracts. */
export const EXTRACT_EXCLUDED_MODES: ReadonlySet<ConversationMode> = new Set([
  "crew_dm",
  "parent_dm",
  "team_group",
]);

export type FinalizeTurnChannel = "sms" | "email" | "app";

export type FinalizeTurnPerspective = "provider" | "customer";

export type FinalizeTurnParticipant = {
  actorId: string;
  role: ParticipantRole | string;
  name?: string | null;
};

/**
 * Structural subset of Inngest's `step` that finalizeTurn needs.
 *
 * Deliberately NOT generic over the handler's return type: Inngest's `step.run`
 * returns `Jsonify<T>` (the value round-trips through the durable step store),
 * not `T`, so a `<T>(...) => Promise<T>` signature is not satisfiable by the
 * real `step` object. Every step this module runs is side-effecting and returns
 * nothing, so the honest signature takes a void handler and discards the
 * result.
 */
export type FinalizeTurnStep = {
  run: (name: string, fn: () => Promise<void>) => Promise<unknown>;
};

export type FinalizeTurnOpts = {
  conversationId: string;
  tenantId: string | null;
  mode: ConversationMode;
  channel: FinalizeTurnChannel;
  actorId: string;
  /** Sender role on this turn (drives extraction perspective). */
  role?: ParticipantRole | string | null;
  participants?: ReadonlyArray<FinalizeTurnParticipant>;
  /** Explicit override for commitment customerActorId / group resolution. */
  customerActorId?: string | null;
  inboundBody: string;
  replyBody: string | null;
  inboundMessageId: string;
  outboundMessageId?: string | null;
  // The canonical shape from the agent loop. Do not redeclare a looser inline
  // type here: `syncProviderTurnToTask` requires `result: string`, and every
  // producer (runAgentLoop) already satisfies it.
  toolCalls?: SerializedToolCall[];
  /** Idempotency key for provider task sync (SMS sid or app:messageId). */
  inboundMessageSid?: string;
  lastInboundAt?: Date;
  /** When false, skip conversation timestamp update. Default true. */
  touchConversation?: boolean;
  /** Optional Inngest step runner for durable step names. */
  step?: FinalizeTurnStep;
};

function shouldExtract(mode: ConversationMode): boolean {
  return !EXTRACT_EXCLUDED_MODES.has(mode);
}

/**
 * Resolve the customer actor for commitment extraction.
 * homeowner_dm / customer speaking in a group → the customer.
 * provider_dm → null (provider is speaking about possibly many customers).
 */
export function resolveCustomerActorIdForTurn(
  opts: Pick<
    FinalizeTurnOpts,
    "mode" | "actorId" | "role" | "participants" | "customerActorId"
  >,
): string | null {
  if (opts.customerActorId) return opts.customerActorId;

  if (opts.mode === "homeowner_dm") return opts.actorId;

  if (opts.mode === "customer_group") {
    if (opts.role === "homeowner") return opts.actorId;
    const homeowner = opts.participants?.find((p) => p.role === "homeowner");
    return homeowner?.actorId ?? null;
  }

  return null;
}

export function resolveExtractionPerspective(
  opts: Pick<FinalizeTurnOpts, "mode" | "role">,
): FinalizeTurnPerspective {
  if (opts.mode === "provider_dm") return "provider";
  if (opts.mode === "customer_group" && opts.role === "provider") {
    return "provider";
  }
  return "customer";
}

async function runNamed(
  step: FinalizeTurnStep | undefined,
  name: string,
  fn: () => Promise<void>,
): Promise<void> {
  if (step) {
    await step.run(name, fn);
    return;
  }
  await fn();
}

/**
 * Shared post-turn hooks. Failures in individual hooks should surface to the
 * caller (Inngest retries the step); callers that want fail-soft should wrap.
 */
export async function finalizeTurn(opts: FinalizeTurnOpts): Promise<void> {
  const touch = opts.touchConversation !== false;
  const replyBody = opts.replyBody?.trim() ? opts.replyBody : null;
  const inboundBody = opts.inboundBody ?? "";

  if (touch) {
    await runNamed(opts.step, "touch-conversation", async () => {
      await prisma.conversation.update({
        where: { id: opts.conversationId },
        data: {
          lastInboundAt: opts.lastInboundAt ?? new Date(),
          lastOutboundAt: new Date(),
        },
      });
    });
  }

  if (
    opts.mode === "provider_dm" &&
    opts.tenantId &&
    replyBody &&
    opts.inboundMessageSid
  ) {
    await runNamed(opts.step, "sync-provider-task", async () => {
      await syncProviderTurnToTask({
        tenantId: opts.tenantId!,
        providerConversationId: opts.conversationId,
        inboundBody,
        inboundMessageSid: opts.inboundMessageSid!,
        outboundBody: replyBody,
        outboundMessageId: opts.outboundMessageId ?? undefined,
        toolCalls: opts.toolCalls ?? [],
      });
    });
  }

  if (replyBody && opts.tenantId && shouldExtract(opts.mode)) {
    const customerActorId = resolveCustomerActorIdForTurn(opts);
    await runNamed(opts.step, "queue-commitment-extraction", async () => {
      await inngest.send({
        name: "comms/commitments.extract",
        data: {
          tenantId: opts.tenantId,
          conversationId: opts.conversationId,
          actorId: opts.actorId,
          customerActorId,
          madeBy: "village",
          outboundText: replyBody,
          mode: opts.mode,
          channel: opts.channel,
        },
      });
    });
  }

  // The customer's text and the reply it got go on the lead
  // record in Village (a new person starts a lead, a reply makes it Contacted).
  if (opts.channel === "sms" && LEAD_MODES.has(opts.mode)) {
    await runNamed(opts.step, "queue-lead-activity", async () => {
      // On the shared number a customer's DM is a house-tenant thread linked
      // to the business (docs/switchboard.md), so the lead's tenant is the link.
      const leadTenantId = await resolveLeadTenantId(opts);
      const leadActivity = leadActivityForTurn({ ...opts, tenantId: leadTenantId }, replyBody);
      if (leadActivity) await queueLeadActivity(leadActivity);
    });
  }

  // Memory extract runs even on silent turns when there is inbound text to
  // learn from (mirrors app chat-turn). Modes on the exclusion list skip.
  if (
    opts.tenantId &&
    shouldExtract(opts.mode) &&
    (inboundBody.trim() || replyBody)
  ) {
    const perspective = resolveExtractionPerspective(opts);
    await runNamed(opts.step, "queue-memory-extraction", async () => {
      await inngest.send({
        name: "comms/memory.extract",
        data: {
          tenantId: opts.tenantId,
          conversationId: opts.conversationId,
          messageId: opts.inboundMessageId,
          actorId: opts.actorId,
          body: inboundBody,
          agentReply: replyBody,
          mode: opts.mode,
          channel: opts.channel,
          perspective,
        },
      });
    });
  }
}

/** Customer-facing SMS threads, where a text can be about a lead. */
const LEAD_MODES: ReadonlySet<ConversationMode> = new Set(["homeowner_dm", "customer_group"]);

/**
 * The business whose lead this thread is about, by the same rule as
 * resolveCustomerThreadProvider: the conversation's linked provider first,
 * else the thread's tenant when it is a real business. Null for an unlinked
 * house-tenant thread (shared-number intake with no business yet).
 */
export async function resolveLeadTenantId(
  opts: Pick<FinalizeTurnOpts, "conversationId" | "tenantId">,
): Promise<string | null> {
  const linked = await loadLinkedProviderProfileId(opts.conversationId).catch(() => null);
  if (linked) return linked;
  if (opts.tenantId && opts.tenantId !== VILLAGE_HOUSE_TENANT_ID) return opts.tenantId;
  // A lead from Village's own ads also sits on a provider's Leads board: the prospect thread's texts move that card like any lead's.
  return loadMetaLeadMirror(opts.conversationId).catch(() => null);
}

async function loadMetaLeadMirror(conversationId: string): Promise<string | null> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (ctx?.collectedFacts ?? {}) as Record<string, unknown>;
  return readFirstSessionMetaLead(facts[FIRST_SESSION_META_LEAD_FACT_KEY])?.mirrorProviderProfileId ?? null;
}

/**
 * What this turn means for the customer's lead: their text (inbound), the
 * owner's text to them in a group (outbound by the owner), and Vinny's reply
 * (outbound by Vinny), in that order. Null outside customer SMS threads.
 * Exported for tests.
 */
export function leadActivityForTurn(
  opts: FinalizeTurnOpts,
  replyBody: string | null,
): LeadActivityEventData | null {
  if (opts.channel !== "sms" || !LEAD_MODES.has(opts.mode) || !tracksLeads(opts.tenantId)) return null;
  const customerActorId = resolveCustomerActorIdForTurn(opts);
  if (!customerActorId) return null;
  const at = (opts.lastInboundAt ?? new Date()).toISOString();
  const key = opts.inboundMessageSid ?? opts.inboundMessageId;
  const items: LeadActivityEventData["items"] = [];
  const inbound = opts.inboundBody?.trim() ?? "";

  if (opts.role === "homeowner" && opts.actorId === customerActorId) {
    items.push({ direction: "inbound", text: inbound || null, at, key: `in:${key}` });
  } else if (opts.role === "provider" && opts.mode === "customer_group" && inbound) {
    items.push({ direction: "outbound", by: "owner", text: inbound, at, key: `owner:${key}` });
  }
  if (replyBody) {
    items.push({
      direction: "outbound",
      by: "vinny",
      text: replyBody,
      // Just after the inbound, so the reply sorts after the text it answers.
      at: new Date(new Date(at).getTime() + 1000).toISOString(),
      key: `reply:${opts.outboundMessageId ?? key}`,
    });
  }
  return items.length > 0 ? { tenantId: opts.tenantId, customerActorId, items } : null;
}
