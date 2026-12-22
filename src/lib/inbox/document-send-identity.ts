// Durable identity for outbound quote/invoice SMS.
// Stored on Message.toolCalls (existing JSON field). Tenant comes from the
// conversation or the caller, never invented on the message row.

import type { InboxTaskKind, InboxTaskStatus, Prisma } from "@prisma/client";

import type { InboxActionReceiptEntityKind } from "@/lib/inbox/types";
import { prisma } from "@/lib/prisma";

const LOOKUP_STATUSES: InboxTaskStatus[] = [
  "open",
  "processing",
  "awaiting_outcome",
  "resolved",
];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type DocumentSendToolName = "send_quote" | "send_invoice";

export type DocumentSendIdentity = {
  toolName: DocumentSendToolName;
  entityKind: "quote" | "invoice";
  entityId?: string;
  taskId?: string;
};

const DOCUMENT_TASK_KINDS: readonly InboxTaskKind[] = [
  "quote_requested",
  "confirm_send",
];

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function documentTaskKindsForTool(
  toolName: DocumentSendToolName,
): InboxTaskKind[] {
  // Narrow: do not include callback_requested. Invoice drafts live on confirm_send;
  // quote sends live on quote_requested or confirm_send.
  if (toolName === "send_invoice") return ["confirm_send", "quote_requested"];
  return ["quote_requested", "confirm_send"];
}

export function buildDocumentSendToolCalls(
  identity: DocumentSendIdentity,
): Prisma.InputJsonValue {
  const input: Record<string, string> = {
    entityKind: identity.entityKind,
  };
  if (identity.entityId && isUuid(identity.entityId)) {
    input.entityId = identity.entityId;
  }
  if (identity.taskId && isUuid(identity.taskId)) {
    input.taskId = identity.taskId;
  }
  return [
    {
      name: identity.toolName,
      input,
    },
  ];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readIdentityFromEntry(entry: unknown): DocumentSendIdentity | null {
  const rec = asRecord(entry);
  if (!rec) return null;
  const name = rec.name;
  if (name !== "send_quote" && name !== "send_invoice") return null;

  const input = asRecord(rec.input) ?? rec;
  const entityKindRaw = input.entityKind;
  const entityIdRaw = input.entityId;
  const inferredKind: "quote" | "invoice" | null =
    entityKindRaw === "quote" || entityKindRaw === "invoice"
      ? entityKindRaw
      : name === "send_quote"
        ? "quote"
        : name === "send_invoice"
          ? "invoice"
          : null;
  const entityId = typeof entityIdRaw === "string" ? entityIdRaw : null;
  const taskIdRaw = input.taskId;
  const taskId = typeof taskIdRaw === "string" && isUuid(taskIdRaw) ? taskIdRaw : undefined;

  if (inferredKind && entityId && isUuid(entityId)) {
    return {
      toolName: name,
      entityKind: inferredKind,
      entityId,
      ...(taskId ? { taskId } : {}),
    };
  }

  if (taskId) {
    return {
      toolName: name,
      entityKind: inferredKind ?? (name === "send_quote" ? "quote" : "invoice"),
      ...(entityId && isUuid(entityId) ? { entityId } : {}),
      taskId,
    };
  }

  return {
    toolName: name,
    entityKind: inferredKind ?? (name === "send_quote" ? "quote" : "invoice"),
  };
}

/** Read task/entity identity from a persisted outbound document toolCalls payload. */
export function parseDocumentSendIdentity(
  toolCalls: unknown,
): DocumentSendIdentity | null {
  if (!Array.isArray(toolCalls)) return null;
  for (const entry of toolCalls) {
    const parsed = readIdentityFromEntry(entry);
    if (parsed) return parsed;
  }
  return null;
}

export function metadataMatchesDocumentEntity(
  metadata: unknown,
  entityKind?: InboxActionReceiptEntityKind | null,
  entityId?: string | null,
): boolean {
  if (!entityKind || !entityId) return false;
  const meta = asRecord(metadata);
  if (!meta) return false;
  if (meta.entityKind === entityKind && meta.entityId === entityId) return true;
  if (entityKind === "quote" && meta.quoteId === entityId) return true;
  if (entityKind === "invoice" && meta.invoiceId === entityId) return true;
  return false;
}

function entityMetadataOr(
  entityKind: "quote" | "invoice",
  entityId: string,
): Prisma.InboxTaskWhereInput {
  const alias = entityKind === "quote" ? "quoteId" : "invoiceId";
  return {
    OR: [
      {
        AND: [
          { metadata: { path: ["entityKind"], equals: entityKind } },
          { metadata: { path: ["entityId"], equals: entityId } },
        ],
      },
      { metadata: { path: [alias], equals: entityId } },
    ],
  };
}

/**
 * Tenant-scoped lookup of the inbox task that owns this document send.
 * Conversation id is a hint; entity UUID + tenant is the durable key.
 */
export async function lookupDocumentInboxTask(opts: {
  tenantId: string;
  conversationId?: string | null;
  entityKind: "quote" | "invoice";
  entityId: string;
  taskId?: string | null;
}): Promise<{ id: string; metadata: Prisma.JsonValue } | null> {
  if (opts.taskId && isUuid(opts.taskId)) {
    const exact = await prisma.inboxTask.findFirst({
      where: { id: opts.taskId, tenantId: opts.tenantId },
      select: { id: true, metadata: true },
    });
    if (exact) return exact;
  }

  if (!isUuid(opts.entityId)) return null;

  const byEntity = await prisma.inboxTask.findMany({
    where: {
      tenantId: opts.tenantId,
      status: { in: LOOKUP_STATUSES },
      kind: { in: [...DOCUMENT_TASK_KINDS] },
      ...entityMetadataOr(opts.entityKind, opts.entityId),
    },
    orderBy: { createdAt: "desc" },
    take: 8,
    select: { id: true, metadata: true, referencedConversationId: true, status: true },
  });

  if (byEntity.length === 1) return byEntity[0]!;
  if (opts.conversationId) {
    const onConv = byEntity.filter(
      (task) => task.referencedConversationId === opts.conversationId,
    );
    if (onConv.length === 1) return onConv[0]!;
  }
  const completions = byEntity.filter(
    (task) => task.status === "awaiting_outcome" || task.status === "resolved",
  );
  if (completions.length === 1) return completions[0]!;

  if (!opts.conversationId) return null;

  const onConversation = await prisma.inboxTask.findMany({
    where: {
      tenantId: opts.tenantId,
      referencedConversationId: opts.conversationId,
      status: { in: LOOKUP_STATUSES },
      kind: { in: [...DOCUMENT_TASK_KINDS] },
    },
    orderBy: { createdAt: "desc" },
    take: 8,
    select: { id: true, metadata: true, status: true },
  });

  const awaiting = onConversation.filter((task) => task.status === "awaiting_outcome");
  if (awaiting.length === 1) return awaiting[0]!;
  const resolved = onConversation.filter((task) => task.status === "resolved");
  if (awaiting.length === 0 && resolved.length === 1) return resolved[0]!;
  if (onConversation.length === 1) return onConversation[0]!;
  return null;
}

/** Stamp entityKind/entityId onto the task so later failure matching is exact. */
export async function stampDocumentTaskEntity(opts: {
  tenantId: string;
  taskId: string;
  entityKind: "quote" | "invoice";
  entityId: string;
}): Promise<void> {
  const task = await prisma.inboxTask.findFirst({
    where: { id: opts.taskId, tenantId: opts.tenantId },
    select: { metadata: true },
  });
  if (!task) return;
  const current = asRecord(task.metadata) ?? {};
  if (metadataMatchesDocumentEntity(current, opts.entityKind, opts.entityId)) {
    return;
  }
  await prisma.inboxTask.update({
    where: { id: opts.taskId },
    data: {
      metadata: {
        ...current,
        entityKind: opts.entityKind,
        entityId: opts.entityId,
        ...(opts.entityKind === "quote" ? { quoteId: opts.entityId } : { invoiceId: opts.entityId }),
      } as Prisma.InputJsonValue,
    },
  });
}
