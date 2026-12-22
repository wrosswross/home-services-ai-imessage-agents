// Bridge provider SMS (provider_dm) work into the linked Needs You task timeline
// so the Inbox pane stays in sync with phone conversations.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { autoResolveInboxTasksOnCompletion } from "@/lib/inbox/auto-resolve-inbox-task";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { clipEventSummary, recordTaskEvent } from "@/lib/inbox/task-events";
import { LINKABLE_INBOX_TASK_STATUSES } from "@/lib/inbox/task-lifecycle";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { SerializedToolCall } from "@/agents/shared/run-loop";

export const ACTIVE_TASK_ID_FACT = "activeTaskId";

/** Linkable Needs You task for a customer thread, newest first.
 * Includes processing and awaiting_outcome so later turns/failures attach.
 */
export async function findOpenInboxTaskForCustomer(
  tenantId: string,
  referencedConversationId: string,
  subjectActorId?: string | null,
): Promise<{ id: string; kind: string } | null> {
  const task = await prisma.inboxTask.findFirst({
    where: {
      tenantId,
      referencedConversationId,
      status: { in: [...LINKABLE_INBOX_TASK_STATUSES] },
      ...(subjectActorId ? { subjectActorId } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, kind: true },
  });
  return task;
}

/** Store activeTaskId on the provider_dm thread when a notify links a customer. */
export async function linkOpenTaskToProviderThread(
  tenantId: string,
  providerConversationId: string,
  referencedConversationId: string,
  subjectActorId?: string | null,
): Promise<string | null> {
  const task = await findOpenInboxTaskForCustomer(
    tenantId,
    referencedConversationId,
    subjectActorId,
  );
  if (!task) return null;

  await mergeCollectedFacts(providerConversationId, {
    referencedConversationId,
    activeTaskId: task.id,
    ...(subjectActorId ? { customerActorId: subjectActorId } : {}),
  });
  return task.id;
}

/** Resolve which open task this provider_dm turn should update. */
export async function resolveLinkedTaskId(
  tenantId: string,
  providerConversationId: string,
): Promise<string | null> {
  const facts = await loadCollectedFacts(providerConversationId);
  const fromFacts = facts[ACTIVE_TASK_ID_FACT];
  if (typeof fromFacts === "string" && fromFacts) {
    const task = await prisma.inboxTask.findFirst({
      where: {
        id: fromFacts,
        tenantId,
        status: { in: [...LINKABLE_INBOX_TASK_STATUSES] },
      },
      select: { id: true },
    });
    if (task) return task.id;
  }

  const ref =
    typeof facts.referencedConversationId === "string"
      ? facts.referencedConversationId
      : null;
  const customerActorId =
    typeof facts.customerActorId === "string" ? facts.customerActorId : null;

  if (!ref) return null;

  const task = await findOpenInboxTaskForCustomer(tenantId, ref, customerActorId);
  if (!task) return null;

  await mergeCollectedFacts(providerConversationId, { activeTaskId: task.id });
  return task.id;
}

async function hasInboundSyncEvent(
  taskId: string,
  tenantId: string,
  inboundMessageSid: string,
): Promise<boolean> {
  const recent = await prisma.inboxTaskEvent.findMany({
    where: { taskId, tenantId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { metadata: true },
  });
  return recent.some((e) => {
    const meta = (e.metadata ?? {}) as Record<string, unknown>;
    return meta.inboundMessageSid === inboundMessageSid;
  });
}

function summarizeToolCalls(toolCalls: SerializedToolCall[]): string | null {
  if (toolCalls.length === 0) return null;
  return toolCalls
    .map((tc) => {
      const preview = clipEventSummary(
        typeof tc.result === "string" ? tc.result : String(tc.result),
        120,
      );
      return `${tc.name}: ${preview}`;
    })
    .join("\n");
}

function documentArtifactFromResult(result: string) {
  const totalMatch = result.match(/Total:\s*(\$[\d,.]+)/);
  const tokenMatch = result.match(/Token:\s*(\S+)/);
  const linkMatch = result.match(/Link:\s*(\S+)/);
  const pdfMatch = result.match(/PDF:\s*(\S+)/);
  return {
    total: totalMatch?.[1] ?? null,
    token: tokenMatch?.[1] ?? null,
    publicUrl: linkMatch?.[1] ?? null,
    pdfUrl: pdfMatch?.[1] ?? null,
    summary: clipEventSummary(result, 300),
  };
}

function extractArtifactsFromTools(
  toolCalls: SerializedToolCall[],
): Record<string, unknown> | null {
  const artifacts: Record<string, unknown> = {};

  for (const tc of toolCalls) {
    const result = typeof tc.result === "string" ? tc.result : "";
    if (tc.name === "relay_to_customer" && /Send it\?/i.test(result)) {
      artifacts.pendingRelayPreview = clipEventSummary(result, 400);
    }
    if (tc.name === "relay_to_customer" && /Message sent to/i.test(result)) {
      artifacts.relaySent = true;
    }
    if (
      (tc.name === "create_quote" || tc.name === "draft_quote") &&
      /Quote (created|drafted)/i.test(result)
    ) {
      artifacts.quoteCreated = documentArtifactFromResult(result);
    }
    if (
      (tc.name === "create_invoice" || tc.name === "draft_invoice") &&
      /Invoice (created|drafted)/i.test(result)
    ) {
      artifacts.invoiceCreated = documentArtifactFromResult(result);
    }
  }

  return Object.keys(artifacts).length > 0 ? artifacts : null;
}

/** Merge artifact patches into the open task's metadata JSON. */
export async function mergeTaskArtifacts(
  tenantId: string,
  taskId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  try {
    const task = await prisma.inboxTask.findFirst({
      where: { id: taskId, tenantId },
      select: { metadata: true },
    });
    if (!task) return;

    const current = (task.metadata ?? {}) as Record<string, unknown>;
    await prisma.inboxTask.update({
      where: { id: taskId },
      data: {
        metadata: { ...current, ...patch, updatedAt: new Date().toISOString() } as never,
      },
    });
  } catch (err) {
    logger.warn("task_sync.merge_artifacts_failed", {
      taskId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export type SyncProviderTurnInput = {
  tenantId: string;
  providerConversationId: string;
  inboundBody: string;
  inboundMessageSid?: string;
  outboundBody: string;
  outboundMessageId?: string;
  toolCalls?: SerializedToolCall[];
};

function customerNameFromArtifacts(
  artifacts: Record<string, unknown> | null,
  toolCalls: SerializedToolCall[] | undefined,
): string {
  for (const tc of toolCalls ?? []) {
    const result = typeof tc.result === "string" ? tc.result : "";
    const match = result.match(/Customer:\s*(.+)/i);
    if (match?.[1]?.trim()) return match[1].trim().slice(0, 80);
  }
  if (artifacts?.invoiceCreated || artifacts?.quoteCreated) return "a customer";
  return "a customer";
}

/**
 * When the Village assistant drafts a quote/invoice from app chat (no linked
 * customer thread), open a confirm_send Needs You task so the approval card
 * still appears in the Inbox.
 */
async function ensureDraftApprovalTask(opts: {
  tenantId: string;
  providerConversationId: string;
  artifacts: Record<string, unknown>;
  toolCalls?: SerializedToolCall[];
  inboundBody: string;
}): Promise<string | null> {
  const isInvoice = Boolean(opts.artifacts.invoiceCreated);
  const isQuote = Boolean(opts.artifacts.quoteCreated);
  if (!isInvoice && !isQuote) return null;

  const customerName = customerNameFromArtifacts(opts.artifacts, opts.toolCalls);
  const docLabel = isInvoice ? "invoice" : "quote";
  const title = `Review drafted ${docLabel} for ${customerName}`;
  const preview = clipEventSummary(
    opts.inboundBody || `Village drafted a ${docLabel} for ${customerName}.`,
    500,
  );

  const created = await createInboxTask({
    tenantId: opts.tenantId,
    kind: "confirm_send",
    title,
    preview,
    referencedConversationId: opts.providerConversationId,
    metadata: {
      trigger: "app_assistant_draft",
      ...opts.artifacts,
    },
    alsoWriteConversationEvent: false,
  });

  if (!created.ok) {
    logger.warn("task_sync.draft_approval_task_failed", {
      tenantId: opts.tenantId,
      reason: created.reason,
    });
    return null;
  }

  await mergeCollectedFacts(opts.providerConversationId, {
    activeTaskId: created.taskId,
  });

  return created.taskId;
}

/** Mirror one provider_dm SMS/app turn onto the linked Needs You task timeline. */
export async function syncProviderTurnToTask(input: SyncProviderTurnInput): Promise<void> {
  try {
    let taskId = await resolveLinkedTaskId(
      input.tenantId,
      input.providerConversationId,
    );

    const toolSummary = input.toolCalls?.length
      ? summarizeToolCalls(input.toolCalls)
      : null;
    const artifacts = input.toolCalls?.length
      ? extractArtifactsFromTools(input.toolCalls)
      : null;

    // App-chat drafts often have no customer-thread task; create one so the
    // Needs You approval card can surface.
    if (!taskId && artifacts) {
      taskId = await ensureDraftApprovalTask({
        tenantId: input.tenantId,
        providerConversationId: input.providerConversationId,
        artifacts,
        toolCalls: input.toolCalls,
        inboundBody: input.inboundBody,
      });
    }

    if (!taskId) return;

    const sid = input.inboundMessageSid;
    if (sid && (await hasInboundSyncEvent(taskId, input.tenantId, sid))) {
      return;
    }

    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId,
      kind: "provider_request",
      body: clipEventSummary(input.inboundBody, 500),
      metadata: {
        source: "provider_sms",
        inboundMessageSid: sid ?? null,
      },
    });

    let replyBody = input.outboundBody;
    if (toolSummary) {
      replyBody = `${replyBody}\n\n[Actions]\n${toolSummary}`;
    }

    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId,
      kind: "village_reply",
      body: clipEventSummary(replyBody, 800),
      metadata: {
        source: "provider_sms",
        outboundMessageId: input.outboundMessageId ?? null,
        ...(artifacts ?? {}),
      },
    });

    if (artifacts) {
      await mergeTaskArtifacts(input.tenantId, taskId, artifacts);
    }

    const task = await prisma.inboxTask.findFirst({
      where: { id: taskId, tenantId: input.tenantId },
      select: {
        referencedConversationId: true,
        subjectActorId: true,
      },
    });

    await autoResolveInboxTasksOnCompletion({
      tenantId: input.tenantId,
      referencedConversationId: task?.referencedConversationId ?? null,
      subjectActorId: task?.subjectActorId ?? null,
      preferredTaskId: taskId,
      toolCalls: input.toolCalls,
      source: "provider_sms",
    });
  } catch (err) {
    logger.warn("task_sync.provider_turn_failed", {
      tenantId: input.tenantId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export type SyncRelayOutcomeInput = {
  tenantId: string;
  providerConversationId: string;
  referencedConversationId: string | null;
  customerActorId: string;
  providerMessage: string;
  outcome: string;
  inboundMessageSid?: string | null;
  metadata?: Record<string, unknown>;
};

/** Record a confirmed relay on the task without a full agent turn body. */
export async function syncRelayOutcomeToTask(input: SyncRelayOutcomeInput): Promise<void> {
  try {
    const taskId = await resolveLinkedTaskId(
      input.tenantId,
      input.providerConversationId,
    );
    if (!taskId) return;

    if (
      input.inboundMessageSid &&
      (await hasInboundSyncEvent(taskId, input.tenantId, input.inboundMessageSid))
    ) {
      return;
    }

    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId,
      kind: "provider_request",
      body: clipEventSummary(input.providerMessage, 200),
      metadata: {
        source: "provider_sms",
        confirmedRelay: true,
        inboundMessageSid: input.inboundMessageSid ?? null,
      },
    });

    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId,
      kind: "village_reply",
      body: input.outcome,
      metadata: { source: "provider_sms", relaySent: true, ...input.metadata },
    });

    await mergeTaskArtifacts(input.tenantId, taskId, {
      relaySent: true,
      pendingRelayPreview: null,
    });

    const task = await prisma.inboxTask.findFirst({
      where: { id: taskId, tenantId: input.tenantId },
      select: {
        referencedConversationId: true,
        subjectActorId: true,
      },
    });

    await autoResolveInboxTasksOnCompletion({
      tenantId: input.tenantId,
      referencedConversationId:
        input.referencedConversationId ?? task?.referencedConversationId ?? null,
      subjectActorId: input.customerActorId ?? task?.subjectActorId ?? null,
      preferredTaskId: taskId,
      relaySent: true,
      source: "pending_relay",
    });
  } catch (err) {
    logger.warn("task_sync.relay_outcome_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** True when the provider was active on SMS about this customer thread recently. */
export async function hasRecentProviderSmsOnTask(
  tenantId: string,
  referencedConversationId: string,
  withinHours: number,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - withinHours * 60 * 60 * 1000);

  const providerActor = await findTenantProviderActor(tenantId);
  if (!providerActor) return false;

  const providerConv = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "provider_dm",
      participants: {
        some: { actorId: providerActor.id, removedAt: null },
      },
    },
    select: { id: true, lastInboundAt: true },
  });

  if (!providerConv?.lastInboundAt || providerConv.lastInboundAt < cutoff) {
    return false;
  }

  const facts = await loadCollectedFacts(providerConv.id);
  return facts.referencedConversationId === referencedConversationId;
}
