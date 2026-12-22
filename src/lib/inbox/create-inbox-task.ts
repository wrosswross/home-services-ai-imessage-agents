import type { ConversationEventKind, InboxTaskKind, Prisma } from "@prisma/client";

import { findMatchingInboxTask } from "@/lib/inbox/task-match";
import { prisma } from "@/lib/prisma";

export type CreateInboxTaskInput = {
  tenantId: string;
  kind: InboxTaskKind;
  title: string;
  preview: string;
  referencedConversationId: string;
  subjectActorId?: string | null;
  metadata?: Record<string, unknown>;
  /** When true (default), also append a ConversationEvent for agent memory. */
  alsoWriteConversationEvent?: boolean;
  conversationEventKind?: ConversationEventKind;
};

export type CreateInboxTaskResult =
  | { ok: true; taskId: string; created: boolean }
  | { ok: false; reason: string };

const TASK_TO_EVENT_KIND: Partial<Record<InboxTaskKind, ConversationEventKind>> = {
  quote_requested: "customer_inquiry",
  callback_requested: "customer_inquiry",
  confirm_send: "quote_sent",
  schedule_conflict: "schedule_change",
  review: "customer_inquiry",
  crew_attention: "status_change",
  lead_gone_quiet: "status_change",
  lead_ads_disconnected: "status_change",
  lead_ads_form_check: "status_change",
  quickbooks_sync: "status_change",
};

/** Create or bump an open Needs You task for a customer/crew conversation. */
export async function createInboxTask(
  input: CreateInboxTaskInput,
): Promise<CreateInboxTaskResult> {
  const preview = input.preview.trim().slice(0, 500);
  const title = input.title.trim().slice(0, 200);
  if (!title || !preview) {
    return { ok: false, reason: "empty_title_or_preview" };
  }

  // A shared-number 1:1 customer thread belongs to the house tenant and is
  // linked to the business (docs/switchboard.md); the business's Needs You
  // task may point at it.
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: input.referencedConversationId,
      active: true,
      OR: [{ tenantId: input.tenantId }, { linkedProviderProfileId: input.tenantId }],
    },
    select: { id: true, mode: true },
  });

  if (!conversation) {
    return { ok: false, reason: "referenced_conversation_not_found" };
  }

  const existing = await findMatchingInboxTask({
    tenantId: input.tenantId,
    referencedConversationId: input.referencedConversationId,
    kind: input.kind,
    subjectActorId: input.subjectActorId ?? null,
    statuses: ["open", "processing"],
  });

  const metadata = (input.metadata ?? {}) as Prisma.InputJsonValue;

  if (existing) {
    // A test lead stays a test lead when another writer refreshes the task
    // without saying. Writers that know set it.
    const existingMeta =
      existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const nextMeta = (input.metadata ?? {}) as Record<string, unknown>;
    const keepTestFlag = existingMeta.isTest === true && !("isTest" in nextMeta);
    await prisma.inboxTask.update({
      where: { id: existing.id },
      data: {
        title,
        preview,
        subjectActorId: input.subjectActorId ?? null,
        metadata: keepTestFlag
          ? ({ ...nextMeta, isTest: true } as Prisma.InputJsonValue)
          : metadata,
        createdAt: new Date(),
      },
    });
    return { ok: true, taskId: existing.id, created: false };
  }

  let sourceConversationEventId: string | null = null;

  if (input.alsoWriteConversationEvent !== false) {
    const eventKind =
      input.conversationEventKind ??
      TASK_TO_EVENT_KIND[input.kind] ??
      "customer_inquiry";

    const event = await prisma.conversationEvent.create({
      data: {
        tenantId: input.tenantId,
        conversationId: input.referencedConversationId,
        customerActorId: input.subjectActorId ?? null,
        kind: eventKind,
        summary: title,
        metadata: {
          ...((input.metadata ?? {}) as Record<string, unknown>),
          inboxTaskKind: input.kind,
          preview,
        },
      },
      select: { id: true },
    });
    sourceConversationEventId = event.id;
  }

  const task = await prisma.inboxTask.create({
    data: {
      tenantId: input.tenantId,
      kind: input.kind,
      status: "open",
      title,
      preview,
      referencedConversationId: input.referencedConversationId,
      subjectActorId: input.subjectActorId ?? null,
      sourceConversationEventId,
      metadata,
    },
    select: { id: true },
  });

  return { ok: true, taskId: task.id, created: true };
}

export type ResolveInboxTaskInput = {
  tenantId: string;
  taskId: string;
  action: "resolve" | "dismiss" | "clear_address_review";
  resolvedByActorId?: string | null;
};

export async function resolveInboxTask(
  input: ResolveInboxTaskInput,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const task = await prisma.inboxTask.findFirst({
    where: {
      id: input.taskId,
      tenantId: input.tenantId,
      status: { in: ["open", "processing", "awaiting_outcome"] },
    },
    select: { id: true, title: true, metadata: true },
  });

  if (!task) {
    return { ok: false, reason: "task_not_found" };
  }

  if (input.action === "clear_address_review") {
    const meta =
      task.metadata && typeof task.metadata === "object" && !Array.isArray(task.metadata)
        ? { ...(task.metadata as Record<string, unknown>) }
        : {};
    const customerName =
      typeof meta.customerName === "string" && meta.customerName.trim()
        ? meta.customerName.trim()
        : null;
    const quoteRequested = meta.quoteRequested === true;
    meta.addressUnresolved = false;

    const nextTitle = customerName
      ? quoteRequested
        ? `New quote request from ${customerName}`
        : `New booking from ${customerName}`
      : task.title.replace(/^Address needs review[:\s—-]*/i, "New booking from ");

    await prisma.inboxTask.update({
      where: { id: task.id },
      data: {
        title: nextTitle,
        metadata: meta as Prisma.InputJsonValue,
      },
    });
    return { ok: true };
  }

  await prisma.inboxTask.update({
    where: { id: task.id },
    data: {
      status: input.action === "dismiss" ? "dismissed" : "resolved",
      resolvedAt: new Date(),
      resolvedByActorId: input.resolvedByActorId ?? null,
    },
  });

  return { ok: true };
}
