/**
 * Customer-group reschedule consent. Runs before the general group agent when
 * a linked JobDay request is still open. Village owns the calendar write.
 */

import type { AgentLoopResult } from "@/agents/shared/run-loop";
import { classifyRescheduleReply } from "@/lib/calendar/classify-reschedule-reply";
import {
  isActiveLinkedReschedule,
  loadLinkedRescheduleRequest,
  updateLinkedRescheduleStatus,
} from "@/lib/calendar/reschedule-request-context";
import {
  applyVillageRescheduleDecision,
  isVillageRescheduleError,
} from "@/lib/calendar/village-reschedule";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export type RescheduleConsentResult = AgentLoopResult & {
  handled: true;
  decision: "accepted" | "declined" | "needs_attention";
};

function idempotencyKey(requestId: string, transportMessageId?: string): string {
  return transportMessageId
    ? `reschedule-consent:${requestId}:${transportMessageId}`
    : `reschedule-consent:${requestId}:body`;
}

async function signalProviderAttention(opts: {
  ctx: Ctx;
  requestId: string;
  jobDayId: string;
  customerBody: string;
}): Promise<void> {
  const preview = opts.customerBody.trim().slice(0, 200) || "Unclear reschedule reply";
  await reopenInboxTask({
    tenantId: opts.ctx.tenantId,
    kind: "schedule_conflict",
    referencedConversationId: opts.ctx.conversationId,
    subjectActorId: opts.ctx.role === "homeowner" ? opts.ctx.actorId : null,
    reason: "ambiguous_reschedule",
    title: "Customer reply needs you",
    preview,
  });
  await createInboxTask({
    tenantId: opts.ctx.tenantId,
    kind: "schedule_conflict",
    title: "Customer reply needs you",
    preview,
    referencedConversationId: opts.ctx.conversationId,
    subjectActorId: opts.ctx.role === "homeowner" ? opts.ctx.actorId : null,
    metadata: {
      requestId: opts.requestId,
      jobDayId: opts.jobDayId,
      reason: "reschedule_reply_ambiguous",
    },
    conversationEventKind: "schedule_change",
  });

  await notifyProvider({
    tenantId: opts.ctx.tenantId,
    sourceConversationId: opts.ctx.conversationId,
    message:
      "A customer replied about the proposed new time, but it was not a clear yes or no. The appointment is unchanged.",
    pendingFacts: { customerActorId: opts.ctx.actorId },
  }).catch((err) => {
    logger.warn("reschedule_consent.provider_notify_failed", {
      err: err instanceof Error ? err.message : String(err),
    });
  });
}

async function recordConsentEvent(opts: {
  ctx: Ctx;
  requestId: string;
  jobDayId: string;
  decision: "accepted" | "declined" | "needs_attention";
  applied: boolean;
}): Promise<void> {
  const summary =
    opts.decision === "accepted"
      ? "Customer accepted the proposed new time."
      : opts.decision === "declined"
        ? "Customer declined the proposed new time."
        : "Customer reply about the proposed new time needs the provider.";

  await prisma.conversationEvent.create({
    data: {
      tenantId: opts.ctx.tenantId,
      conversationId: opts.ctx.conversationId,
      customerActorId: opts.ctx.role === "homeowner" ? opts.ctx.actorId : null,
      kind: "schedule_change",
      summary,
      metadata: {
        requestId: opts.requestId,
        jobDayId: opts.jobDayId,
        decision: opts.decision,
        applied: opts.applied,
      },
    },
  });
}

function replyFor(decision: "accepted" | "declined" | "needs_attention"): string {
  if (decision === "accepted") {
    return "Thanks, you are all set for the new time.";
  }
  if (decision === "declined") {
    return "No problem. We will keep the original time.";
  }
  return "I will check with your provider and follow up shortly.";
}

/**
 * When the conversation has an active linked request, classify the homeowner
 * reply and call Village. Returns null so the general agent can run otherwise.
 */
export async function handleCustomerRescheduleConsent(
  ctx: Ctx,
  body: string,
  transportMessageId?: string,
): Promise<RescheduleConsentResult | null> {
  if (ctx.mode !== "customer_group") return null;
  if (ctx.role !== "homeowner") return null;

  const linked = await loadLinkedRescheduleRequest(ctx.conversationId);
  if (!isActiveLinkedReschedule(linked)) return null;

  const decision = classifyRescheduleReply(body);
  const village = await applyVillageRescheduleDecision({
    providerProfileId: ctx.tenantId,
    requestId: linked.requestId,
    decision,
    idempotencyKey: idempotencyKey(linked.requestId, transportMessageId),
  });

  if (isVillageRescheduleError(village)) {
    logger.warn("reschedule_consent.village_failed", {
      requestId: linked.requestId,
      decision,
      status: village.status,
    });
    // Do not tell the customer the time changed when Village did not apply it.
    const safeDecision = "needs_attention" as const;
    await updateLinkedRescheduleStatus(ctx.conversationId, safeDecision);
    await signalProviderAttention({
      ctx,
      requestId: linked.requestId,
      jobDayId: linked.jobDayId,
      customerBody: body,
    });
    return {
      handled: true,
      decision: safeDecision,
      text: replyFor(safeDecision),
      toolCalls: [],
    };
  }

  await updateLinkedRescheduleStatus(ctx.conversationId, village.status);
  await recordConsentEvent({
    ctx,
    requestId: linked.requestId,
    jobDayId: linked.jobDayId,
    decision,
    applied: village.applied,
  });

  if (decision === "needs_attention" && !village.replayed) {
    await signalProviderAttention({
      ctx,
      requestId: linked.requestId,
      jobDayId: linked.jobDayId,
      customerBody: body,
    });
  }

  logger.info("reschedule_consent.handled", {
    conversationId: ctx.conversationId,
    requestId: linked.requestId,
    decision,
    applied: village.applied,
    replayed: village.replayed,
  });

  return {
    handled: true,
    decision,
    text: replyFor(decision),
    toolCalls: [],
  };
}
