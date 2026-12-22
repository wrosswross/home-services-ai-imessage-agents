// Inbox task lifecycle: status transitions, typed receipts, and reopen.
// Actions stay visible until a server-confirmed send or mutation.

import type { InboxTaskKind, InboxTaskStatus, Prisma } from "@prisma/client";

import { metadataMatchesDocumentEntity } from "@/lib/inbox/document-send-identity";
import { findMatchingInboxTask } from "@/lib/inbox/task-match";
import { clipEventSummary } from "@/lib/inbox/task-events";
import type {
  InboxActionReceipt,
  InboxActionReceiptEntityKind,
  InboxChannel,
  InboxExternalOutcomeState,
  InboxProviderActionState,
  InboxReceiptDelivery,
  InboxReceiptDeliveryReasonCode,
  InboxReceiptDeliveryStatus,
  InboxTaskStatusValue,
} from "@/lib/inbox/types";
import { logger } from "@/lib/logger";
import { prisma, prismaDirect } from "@/lib/prisma";

export const ACTIONABLE_INBOX_TASK_STATUSES: readonly InboxTaskStatus[] = [
  "open",
  "processing",
];

export const LINKABLE_INBOX_TASK_STATUSES: readonly InboxTaskStatus[] = [
  "open",
  "processing",
  "awaiting_outcome",
];

export const RECENT_COMPLETION_STATUSES: readonly InboxTaskStatus[] = [
  "awaiting_outcome",
  "resolved",
];

export type ReopenInboxTaskReason =
  | "delivery_failure"
  | "new_customer_decision"
  | "crew_issue"
  | "ambiguous_reschedule";

export type ReopenInboxTaskInput = {
  tenantId: string;
  referencedConversationId: string;
  kind?: InboxTaskKind | InboxTaskKind[];
  subjectActorId?: string | null;
  reason: ReopenInboxTaskReason;
  title?: string;
  preview?: string;
  entityKind?: InboxActionReceiptEntityKind | null;
  entityId?: string | null;
  /** Exact comms inbox task. Tenant-scoped; never trusted without tenantId. */
  taskId?: string | null;
};

export type ReopenInboxTaskResult =
  | { ok: true; taskId: string; reopened: boolean }
  | { ok: false; reason: string };

export type BuildActionReceiptInput = {
  recipient: string;
  channel: InboxChannel;
  amountCents?: number | null;
  timestamp?: Date;
  providerActionState: InboxProviderActionState;
  externalOutcomeState: InboxExternalOutcomeState;
  entityKind?: InboxActionReceiptEntityKind | null;
  entityId?: string | null;
  delivery?: InboxActionReceipt["delivery"];
  deliveries?: InboxActionReceipt["deliveries"];
};

export type TransitionInboxTaskInput = {
  tenantId: string;
  taskId: string;
  nextStatus: Extract<InboxTaskStatusValue, "processing" | "awaiting_outcome" | "resolved">;
  resolvedByActorId?: string | null;
};

/** Provider still owes an action. awaiting_outcome is not unresolved. */
export function isUnresolvedProviderAction(
  status: InboxTaskStatusValue | InboxTaskStatus,
): boolean {
  return status === "open" || status === "processing";
}

export function isRecentCompletionStatus(
  status: InboxTaskStatusValue | InboxTaskStatus,
): boolean {
  return status === "awaiting_outcome" || status === "resolved";
}

export function buildActionReceipt(input: BuildActionReceiptInput): InboxActionReceipt {
  return {
    recipient: input.recipient,
    channel: input.channel,
    amountCents: input.amountCents ?? null,
    timestamp: (input.timestamp ?? new Date()).toISOString(),
    providerActionState: input.providerActionState,
    externalOutcomeState: input.externalOutcomeState,
    entityKind: input.entityKind ?? null,
    entityId: input.entityId ?? null,
    ...(input.delivery ? { delivery: input.delivery } : {}),
    ...(input.deliveries && input.deliveries.length > 0
      ? { deliveries: input.deliveries }
      : {}),
  };
}

function receiptFromUnknown(value: unknown): InboxActionReceipt | null {
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  const nested = rec.receipt && typeof rec.receipt === "object" ? rec.receipt : rec;
  const candidate = nested as Record<string, unknown>;
  if (typeof candidate.recipient !== "string") return null;
  if (candidate.channel !== "sms" && candidate.channel !== "email") return null;
  if (
    candidate.providerActionState !== "pending" &&
    candidate.providerActionState !== "done" &&
    candidate.providerActionState !== "failed"
  ) {
    return null;
  }
  if (
    candidate.externalOutcomeState !== "pending" &&
    candidate.externalOutcomeState !== "succeeded" &&
    candidate.externalOutcomeState !== "failed" &&
    candidate.externalOutcomeState !== "needs_decision"
  ) {
    return null;
  }
  if (typeof candidate.timestamp !== "string") return null;

  const entityKind =
    candidate.entityKind === "quote" ||
    candidate.entityKind === "invoice" ||
    candidate.entityKind === "booking"
      ? candidate.entityKind
      : null;

  const deliveryRaw =
    candidate.delivery && typeof candidate.delivery === "object"
      ? (candidate.delivery as Record<string, unknown>)
      : null;
  const deliveryStatus = deliveryRaw?.status;
  const delivery: InboxActionReceipt["delivery"] =
    deliveryStatus === "queued" ||
    deliveryStatus === "sent" ||
    deliveryStatus === "delivered" ||
    deliveryStatus === "failed" ||
    deliveryStatus === "unknown"
      ? {
          status: deliveryStatus,
          errorReason:
            typeof deliveryRaw?.errorReason === "string" ? deliveryRaw.errorReason : null,
        }
      : undefined;
  const deliveries = parseReceiptDeliveries(candidate.deliveries);

  return {
    recipient: candidate.recipient,
    channel: candidate.channel,
    amountCents: typeof candidate.amountCents === "number" ? candidate.amountCents : null,
    timestamp: candidate.timestamp,
    providerActionState: candidate.providerActionState,
    externalOutcomeState: candidate.externalOutcomeState,
    entityKind,
    entityId: typeof candidate.entityId === "string" ? candidate.entityId : null,
    ...(delivery ? { delivery } : {}),
    ...(deliveries ? { deliveries } : {}),
  };
}

const RECEIPT_DELIVERY_STATUSES = new Set<InboxReceiptDeliveryStatus>([
  "queued",
  "sent",
  "delivered",
  "failed",
  "skipped",
  "unknown",
]);

const RECEIPT_REASON_CODES = new Set<InboxReceiptDeliveryReasonCode>([
  "no_email",
  "no_email_endpoint",
  "no_phone",
  "missing_phone",
  "suppressed",
  "sms_suppressed",
  "opted_out",
  "proactive_disabled",
  "outbound_email_disabled",
  "empty_message",
  "no_channel",
  "channel_already_sent",
  "channel_unknown",
]);

function parseReceiptDeliveries(value: unknown): InboxReceiptDelivery[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const rows: InboxReceiptDelivery[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.channel !== "sms" && rec.channel !== "email") continue;
    if (
      typeof rec.status !== "string" ||
      !RECEIPT_DELIVERY_STATUSES.has(rec.status as InboxReceiptDeliveryStatus)
    ) {
      continue;
    }
    const reasonCode =
      typeof rec.reasonCode === "string" &&
      RECEIPT_REASON_CODES.has(rec.reasonCode as InboxReceiptDeliveryReasonCode)
        ? (rec.reasonCode as InboxReceiptDeliveryReasonCode)
        : undefined;
    rows.push(
      reasonCode
        ? {
            channel: rec.channel,
            status: rec.status as InboxReceiptDeliveryStatus,
            reasonCode,
          }
        : {
            channel: rec.channel,
            status: rec.status as InboxReceiptDeliveryStatus,
          },
    );
  }
  return rows.length > 0 ? rows : undefined;
}

/** Latest typed receipt on a task timeline, if one was recorded. */
export function extractLatestActionReceipt(
  events: Array<{ kind: string; metadata?: unknown }>,
): InboxActionReceipt | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (
      event.kind !== "action_receipt" &&
      event.kind !== "external_outcome" &&
      event.kind !== "delivery_failure"
    ) {
      continue;
    }
    const receipt = receiptFromUnknown(event.metadata);
    if (receipt) return receipt;
  }
  return null;
}

function metadataMatchesEntity(
  metadata: unknown,
  entityKind?: InboxActionReceiptEntityKind | null,
  entityId?: string | null,
): boolean {
  if (!entityKind || !entityId) return true;
  if (metadataMatchesDocumentEntity(metadata, entityKind, entityId)) return true;
  if (!metadata || typeof metadata !== "object") return false;
  const meta = metadata as Record<string, unknown>;
  if (entityKind === "booking" && meta.bookingId === entityId) return true;
  const receipt = meta.receipt;
  if (receipt && typeof receipt === "object") {
    return metadataMatchesDocumentEntity(receipt, entityKind, entityId);
  }
  return false;
}

export type TransitionWithReceiptInput = TransitionInboxTaskInput & {
  receipt: InboxActionReceipt;
  body: string;
  extraMetadata?: Record<string, unknown>;
};

const TRANSITIONABLE_FROM: InboxTaskStatus[] = [
  "open",
  "processing",
  "awaiting_outcome",
];

function completionToolFromMetadata(extra?: Record<string, unknown>): string | null {
  const tool = extra?.completionTool;
  return typeof tool === "string" && tool.trim() ? tool : null;
}

/**
 * Status change + typed receipt in one write. Re-runs repair a missing receipt
 * instead of advancing again without one.
 */
export async function transitionInboxTaskWithReceipt(
  input: TransitionWithReceiptInput,
): Promise<{ ok: true; repaired?: boolean } | { ok: false; reason: string }> {
  const task = await prisma.inboxTask.findFirst({
    where: {
      id: input.taskId,
      tenantId: input.tenantId,
    },
    select: { id: true, status: true },
  });
  if (!task) return { ok: false, reason: "task_not_found" };

  const alreadyAtTarget = task.status === input.nextStatus;
  if (!alreadyAtTarget && !TRANSITIONABLE_FROM.includes(task.status)) {
    return { ok: false, reason: "task_not_found" };
  }

  const completionTool = completionToolFromMetadata(input.extraMetadata);
  if (alreadyAtTarget) {
    const existing = await prisma.inboxTaskEvent.findFirst({
      where: {
        tenantId: input.tenantId,
        taskId: task.id,
        kind: "action_receipt",
        ...(completionTool
          ? { metadata: { path: ["completionTool"], equals: completionTool } }
          : {}),
      },
      select: { id: true },
    });
    if (existing) return { ok: true, repaired: false };
  }

  const now = new Date();
  const eventMetadata = {
    receipt: input.receipt,
    ...input.extraMetadata,
  } as Prisma.InputJsonValue;

  await prismaDirect.$transaction(async (tx) => {
    if (!alreadyAtTarget) {
      await tx.inboxTask.update({
        where: { id: task.id },
        data: {
          status: input.nextStatus,
          resolvedAt:
            input.nextStatus === "awaiting_outcome" || input.nextStatus === "resolved"
              ? now
              : null,
          resolvedByActorId: input.resolvedByActorId ?? null,
        },
      });
    }

    await tx.inboxTaskEvent.create({
      data: {
        tenantId: input.tenantId,
        taskId: task.id,
        kind: "action_receipt",
        body: clipEventSummary(input.body),
        metadata: eventMetadata,
      },
    });
  });

  return { ok: true, repaired: alreadyAtTarget };
}

/** @deprecated Prefer transitionInboxTaskWithReceipt so the receipt cannot be lost. */
export async function transitionInboxTask(
  input: TransitionInboxTaskInput,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const task = await prisma.inboxTask.findFirst({
    where: {
      id: input.taskId,
      tenantId: input.tenantId,
      status: { in: TRANSITIONABLE_FROM },
    },
    select: { id: true },
  });
  if (!task) return { ok: false, reason: "task_not_found" };

  const now = new Date();
  await prisma.inboxTask.update({
    where: { id: task.id },
    data: {
      status: input.nextStatus,
      resolvedAt:
        input.nextStatus === "awaiting_outcome" || input.nextStatus === "resolved"
          ? now
          : input.nextStatus === "processing"
            ? null
            : now,
      resolvedByActorId: input.resolvedByActorId ?? null,
    },
  });
  return { ok: true };
}

function reopenEventForReason(reason: ReopenInboxTaskReason): {
  kind: "delivery_failure" | "external_outcome";
  body: string;
} {
  switch (reason) {
    case "delivery_failure":
      return {
        kind: "delivery_failure",
        body: "Delivery failed. This Needs You item is open again.",
      };
    case "new_customer_decision":
      return {
        kind: "external_outcome",
        body: "Customer sent a new decision. This Needs You item is open again.",
      };
    case "crew_issue":
      return {
        kind: "external_outcome",
        body: "Crew reported a new issue. This Needs You item is open again.",
      };
    case "ambiguous_reschedule":
      return {
        kind: "external_outcome",
        body: "Customer reply about the new time was unclear. This Needs You item is open again.",
      };
  }
}

function preferCompletionTask<
  T extends { id: string; status: InboxTaskStatus },
>(tasks: T[]): T | null {
  const awaiting = tasks.filter((task) => task.status === "awaiting_outcome");
  if (awaiting.length === 1) return awaiting[0]!;
  if (awaiting.length > 1) return null;
  const resolved = tasks.filter((task) => task.status === "resolved");
  if (resolved.length === 1) return resolved[0]!;
  if (resolved.length > 1) return null;
  if (tasks.length === 1) return tasks[0]!;
  return null;
}

async function findDeliveryFailureTask(
  input: ReopenInboxTaskInput,
): Promise<{ id: string; status: InboxTaskStatus } | null> {
  if (input.taskId) {
    const exact = await prisma.inboxTask.findFirst({
      where: { id: input.taskId, tenantId: input.tenantId },
      select: { id: true, status: true, metadata: true },
    });
    return exact;
  }

  const statuses: InboxTaskStatus[] = [
    ...LINKABLE_INBOX_TASK_STATUSES,
    ...RECENT_COMPLETION_STATUSES,
    "dismissed",
  ];
  const hasEntity = Boolean(input.entityKind && input.entityId);

  if (hasEntity && (input.entityKind === "quote" || input.entityKind === "invoice") && input.entityId) {
    const entityKind = input.entityKind;
    const entityId = input.entityId;
    const alias = entityKind === "quote" ? "quoteId" : "invoiceId";
    const byEntity = await prisma.inboxTask.findMany({
      where: {
        tenantId: input.tenantId,
        status: { in: statuses },
        ...(input.kind
          ? { kind: Array.isArray(input.kind) ? { in: input.kind } : input.kind }
          : { kind: { in: ["quote_requested", "confirm_send"] } }),
        OR: [
          {
            AND: [
              { metadata: { path: ["entityKind"], equals: entityKind } },
              { metadata: { path: ["entityId"], equals: entityId } },
            ],
          },
          { metadata: { path: [alias], equals: entityId } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        metadata: true,
        referencedConversationId: true,
      },
    });

    const onConv = byEntity.filter(
      (task) => task.referencedConversationId === input.referencedConversationId,
    );
    const pool = onConv.length > 0 ? onConv : byEntity;
    const picked = preferCompletionTask(pool);
    if (picked) return picked;
  }

  const candidates = await prisma.inboxTask.findMany({
    where: {
      tenantId: input.tenantId,
      referencedConversationId: input.referencedConversationId,
      status: { in: statuses },
      ...(input.kind
        ? { kind: Array.isArray(input.kind) ? { in: input.kind } : input.kind }
        : {}),
      ...(input.subjectActorId ? { subjectActorId: input.subjectActorId } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, metadata: true },
  });

  let aligned = hasEntity
    ? candidates.filter((task) =>
        metadataMatchesEntity(task.metadata, input.entityKind, input.entityId),
      )
    : candidates;

  if (hasEntity && aligned.length === 0 && candidates.length > 0) {
    const receipts = await prisma.inboxTaskEvent.findMany({
      where: {
        tenantId: input.tenantId,
        taskId: { in: candidates.map((task) => task.id) },
        kind: { in: ["action_receipt", "external_outcome"] },
      },
      select: { taskId: true, metadata: true },
    });
    const matchingIds = new Set(
      receipts
        .filter((event) =>
          metadataMatchesEntity(event.metadata, input.entityKind, input.entityId),
        )
        .map((event) => event.taskId),
    );
    aligned = candidates.filter((task) => matchingIds.has(task.id));
  }

  if (hasEntity) {
    return preferCompletionTask(aligned);
  }

  // Old messages without identity: unique conversation task only.
  return aligned.length === 1 ? aligned[0]! : null;
}

/**
 * Tenant-scoped reopen: reuse the matching conversation+kind task, make it
 * visible, clear resolved fields, and record the typed trigger event.
 * Delivery failure never picks an arbitrary latest task of another kind.
 */
export async function reopenInboxTask(
  input: ReopenInboxTaskInput,
): Promise<ReopenInboxTaskResult> {
  try {
    const task =
      input.reason === "delivery_failure"
        ? await findDeliveryFailureTask(input)
        : await findMatchingInboxTask({
            tenantId: input.tenantId,
            referencedConversationId: input.referencedConversationId,
            kind: input.kind,
            subjectActorId: input.subjectActorId ?? null,
            statuses: [
              ...LINKABLE_INBOX_TASK_STATUSES,
              "resolved",
              "dismissed",
            ],
          });

    if (!task) {
      return { ok: false, reason: "task_not_found" };
    }

    const alreadyVisible = isUnresolvedProviderAction(task.status);
    const event = reopenEventForReason(input.reason);
    const title = input.title?.trim().slice(0, 200);
    const preview = input.preview?.trim().slice(0, 500);

    await prismaDirect.$transaction(async (tx) => {
      if (!alreadyVisible) {
        await tx.inboxTask.update({
          where: { id: task.id },
          data: {
            status: "open",
            resolvedAt: null,
            resolvedByActorId: null,
            ...(title ? { title } : {}),
            ...(preview ? { preview } : {}),
          },
        });
      }

      if (!alreadyVisible || input.reason === "delivery_failure") {
        await tx.inboxTaskEvent.create({
          data: {
            tenantId: input.tenantId,
            taskId: task.id,
            kind: event.kind,
            body: event.body,
            metadata: {
              reopenReason: input.reason,
              reopened: !alreadyVisible,
              ...(input.entityKind ? { entityKind: input.entityKind } : {}),
              ...(input.entityId ? { entityId: input.entityId } : {}),
            },
          },
        });
      }
    });

    if (!alreadyVisible) {
      logger.info("inbox_task.reopened", {
        tenantId: input.tenantId,
        taskId: task.id,
        reason: input.reason,
      });
    }

    return { ok: true, taskId: task.id, reopened: !alreadyVisible };
  } catch (err) {
    logger.warn("inbox_task.reopen_failed", {
      tenantId: input.tenantId,
      referencedConversationId: input.referencedConversationId,
      reason: input.reason,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: "reopen_failed" };
  }
}

export function parseReceiptMetadata(metadata: Prisma.JsonValue | null): InboxActionReceipt | null {
  return receiptFromUnknown(metadata);
}
