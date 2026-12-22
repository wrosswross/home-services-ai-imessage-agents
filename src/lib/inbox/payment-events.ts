// Payment events Village mirrors into comms: a
// homeowner turned autopay off, a charge failed, a refund, a dispute. Village
// owns the payment state; this is the record on the ConversationEvent spine,
// so the invoice's Activity and Vinny's briefing see it. Hung on the owner's
// thread, like other owner-facing notices: the customer may have no thread.

import type { InboxTaskKind } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { resolveDocumentConversationIdByPhone } from "@/lib/inbox/resolve-threads";
import { recordTaskEvent } from "@/lib/inbox/task-events";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const PAYMENT_EVENT_KINDS = [
  "autopay_turned_off",
  "autopay_charge_failed",
  "autopay_failed",
  // A claimed charge Village couldn't confirm with Stripe (the late-resume
  // lookup failed). Same task kind as autopay_failed, its own wording.
  "autopay_unconfirmed",
  "refunded",
  "disputed",
] as const;

export const PaymentEventSchema = z.object({
  kind: z.enum(PAYMENT_EVENT_KINDS),
  idempotencyKey: z.string().min(1).max(160),
  customerId: z.string().uuid(),
  invoiceId: z.string().uuid().nullish(),
  serviceAgreementId: z.string().uuid().nullish(),
  summary: z.string().min(1).max(500),
  amountCents: z.number().int().nonnegative().nullish(),
});

export type PaymentEvent = z.infer<typeof PaymentEventSchema>;

/** Kinds the owner has to decide on: one Needs You task each. */
const TASK_KIND_BY_EVENT: Partial<Record<PaymentEvent["kind"], InboxTaskKind>> = {
  autopay_failed: "autopay_failed",
  // No new InboxTaskKind (no migration): the title and quick action differ.
  autopay_unconfirmed: "autopay_failed",
  disputed: "payment_disputed",
};

/** Task titles by event kind, so two events on one task kind can read differently. */
const TASK_TITLE: Partial<Record<PaymentEvent["kind"], (name: string) => string>> = {
  autopay_failed: (name) => `Card didn't go through for ${name}`,
  autopay_unconfirmed: (name) => `Couldn't confirm the card charge for ${name}`,
  disputed: (name) => `${name} disputed a card payment`,
};

/** Title prefix of the unconfirmed-charge task (Vinny can't text a pay link for it). */
export const AUTOPAY_UNCONFIRMED_TITLE_PREFIX = "Couldn't confirm the card charge";

export type RecordPaymentEventResult =
  | { status: "recorded"; eventId: string; taskId?: string }
  | { status: "duplicate"; eventId: string }
  | { status: "skipped"; reason: "no_provider_thread" };

/**
 * Writes the event once per idempotencyKey, and for the kinds the owner has
 * to decide on, its Needs You task in the same transaction: an event is never
 * left without its task. A replay whose task is missing (written before this
 * was transactional, or lost) gets the task now.
 */
export async function recordPaymentEvent(
  tenantId: string,
  event: PaymentEvent,
): Promise<RecordPaymentEventResult> {
  const taskKind = TASK_KIND_BY_EVENT[event.kind];
  const existing = await prisma.conversationEvent.findFirst({
    where: {
      tenantId,
      kind: "status_change",
      metadata: { path: ["paymentEventKey"], equals: event.idempotencyKey },
    },
    select: { id: true, conversationId: true },
  });
  if (existing) {
    if (taskKind) await ensurePaymentTask(tenantId, event, taskKind, existing);
    return { status: "duplicate", eventId: existing.id };
  }

  const providerConv = await prisma.conversation.findFirst({
    where: { tenantId, mode: "provider_dm", active: true },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true },
  });
  if (!providerConv) {
    logger.info("payment_event.no_provider_thread", { tenantId, kind: event.kind });
    return { status: "skipped", reason: "no_provider_thread" };
  }
  // Reads before the transaction; the writes below are all or nothing.
  const target = taskKind ? await taskTarget(tenantId, event, providerConv.id) : null;

  const written = await prisma.$transaction(async (tx) => {
    // Two deliveries of one event racing: the second waits here, then sees the first.
    await lockPaymentEvent(tx, tenantId, event.idempotencyKey);
    const raced = await tx.conversationEvent.findFirst({
      where: {
        tenantId,
        kind: "status_change",
        metadata: { path: ["paymentEventKey"], equals: event.idempotencyKey },
      },
      select: { id: true },
    });
    if (raced) return { eventId: raced.id, taskId: undefined, duplicate: true };
    const created = await tx.conversationEvent.create({
      data: {
        tenantId,
        conversationId: providerConv.id,
        kind: "status_change",
        summary: event.summary,
        metadata: eventMetadata(event),
      },
      select: { id: true },
    });
    const task =
      taskKind && target ? await createTask(tx, tenantId, event, taskKind, target, created.id) : null;
    return { eventId: created.id, taskId: task?.id, duplicate: false };
  });
  if (written.duplicate) return { status: "duplicate", eventId: written.eventId };
  if (written.taskId) await startTaskTimeline(tenantId, event, written.taskId);
  return {
    status: "recorded",
    eventId: written.eventId,
    ...(written.taskId ? { taskId: written.taskId } : {}),
  };
}

/** Serializes every write for one payment event (first delivery and replays alike). */
async function lockPaymentEvent(
  tx: Prisma.TransactionClient,
  tenantId: string,
  idempotencyKey: string,
): Promise<void> {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`payment-event:${tenantId}:${idempotencyKey}`}))`,
  );
}

/**
 * The task's timeline starts with what happened. Written through
 * recordTaskEvent like every other timeline row, after the task commits:
 * the event and its task are the all-or-nothing pair, and a missing first
 * row (recordTaskEvent is fail-soft) never undoes them.
 */
async function startTaskTimeline(
  tenantId: string,
  event: PaymentEvent,
  taskId: string,
): Promise<void> {
  await recordTaskEvent({
    tenantId,
    taskId,
    kind: "external_outcome",
    body: event.summary,
    metadata: { paymentEventKey: event.idempotencyKey },
  });
}

function eventMetadata(event: PaymentEvent): Prisma.InputJsonValue {
  return {
    kind: `payment_${event.kind}`,
    paymentEventKey: event.idempotencyKey,
    villageCustomerId: event.customerId,
    ...(event.serviceAgreementId ? { serviceAgreementId: event.serviceAgreementId } : {}),
    ...(event.amountCents != null ? { amountCents: event.amountCents } : {}),
    ...(event.invoiceId
      ? { invoiceId: event.invoiceId, entityKind: "invoice", entityId: event.invoiceId }
      : {}),
  };
}

type TaskTarget = { name: string; conversationId: string };

/**
 * The customer's group thread when the provider has one, so the owner's
 * quick action reaches them, else the owner's own thread. Only
 * provider-tenant threads are referenced: on the shared number a customer's
 * 1:1 thread lives under the house tenant (docs/switchboard.md), and a task
 * must never point across tenants. This runs from a Village webhook hop
 * signed for the provider, never from a homeowner message.
 */
async function taskTarget(
  tenantId: string,
  event: PaymentEvent,
  providerConversationId: string,
): Promise<TaskTarget> {
  const customer = await prisma.$queryRaw<Array<{ name: string; phone: string | null }>>(
    Prisma.sql`
      SELECT name, phone FROM public.customers
      WHERE id = ${event.customerId}::uuid AND provider_profile_id = ${tenantId}::uuid
      LIMIT 1
    `,
  );
  const customerConversationId = await resolveDocumentConversationIdByPhone(
    tenantId,
    customer[0]?.phone ?? null,
  );
  return {
    name: customer[0]?.name?.trim() || "A customer",
    conversationId: customerConversationId ?? providerConversationId,
  };
}

/** One Needs You task per payment event, never merged with another customer's. */
async function createTask(
  tx: Prisma.TransactionClient,
  tenantId: string,
  event: PaymentEvent,
  kind: InboxTaskKind,
  target: TaskTarget,
  sourceConversationEventId: string,
): Promise<{ id: string }> {
  const title = TASK_TITLE[event.kind] ?? TASK_TITLE.autopay_failed!;
  const task = await tx.inboxTask.create({
    data: {
      tenantId,
      kind,
      status: "open",
      title: title(target.name).slice(0, 200),
      preview: event.summary.slice(0, 500),
      referencedConversationId: target.conversationId,
      sourceConversationEventId,
      metadata: {
        paymentEventKey: event.idempotencyKey,
        villageCustomerId: event.customerId,
        customerName: target.name,
        ...(event.invoiceId ? { invoiceId: event.invoiceId } : {}),
        ...(event.serviceAgreementId ? { serviceAgreementId: event.serviceAgreementId } : {}),
        ...(event.amountCents != null ? { amountCents: event.amountCents } : {}),
      },
    },
    select: { id: true },
  });
  return task;
}

/**
 * A replay makes sure the event's task exists; it never opens a second one.
 * Two replays racing take the same lock as the first delivery, and the second
 * finds the first's task once it gets the lock.
 */
async function ensurePaymentTask(
  tenantId: string,
  event: PaymentEvent,
  kind: InboxTaskKind,
  existing: { id: string; conversationId: string },
): Promise<void> {
  const taskWhere = {
    tenantId,
    kind,
    metadata: { path: ["paymentEventKey"], equals: event.idempotencyKey },
  };
  if (await prisma.inboxTask.findFirst({ where: taskWhere, select: { id: true } })) return;
  const target = await taskTarget(tenantId, event, existing.conversationId);
  const created = await prisma.$transaction(async (tx) => {
    await lockPaymentEvent(tx, tenantId, event.idempotencyKey);
    if (await tx.inboxTask.findFirst({ where: taskWhere, select: { id: true } })) return null;
    return createTask(tx, tenantId, event, kind, target, existing.id);
  });
  if (created) await startTaskTimeline(tenantId, event, created.id);
}
