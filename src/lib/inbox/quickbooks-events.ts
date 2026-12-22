// QuickBooks failures Village sends here.
// One open quickbooks_sync Needs You item per cause: a customer waiting for
// the owner's pick, an item turned off in QuickBooks, an Intuit error code.
// Each new invoice the same cause holds joins that item (title and preview
// re-rendered), so five invoices on one turned-off item are one decision.
// When an invoice goes, Village says so; it leaves every item it was on, and
// an item left with no invoices is resolved. The resolve can name its part:
// a payment that went leaves only payment_rejected items, an invoice that
// went leaves the rest, so one never clears a hold on the other. No part
// (a cancel or a void) leaves them all. No text: QuickBooks problems wait in
// Needs You, they never interrupt the owner.

import type { InboxTaskKind, Prisma } from "@prisma/client";
import { Prisma as PrismaNs } from "@prisma/client";
import { z } from "zod";

import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import { recordTaskEvent } from "@/lib/inbox/task-events";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  quickBooksTaskCopy,
  type QuickBooksCause,
  type QuickBooksInvoiceRef,
} from "@/lib/quickbooks/quickbooks-copy";

export const QUICKBOOKS_SYNC_KIND =
  "quickbooks_sync" as const satisfies InboxTaskKind;

const CAUSES = [
  "customer_pick",
  "customer_failed",
  "customer_off",
  "item_off",
  "no_customer",
  "invoice_rejected",
  "payment_rejected",
] as const satisfies readonly QuickBooksCause[];

const InvoiceRefSchema = z.object({
  id: z.string().uuid(),
  number: z.string().min(1).max(40),
  customerName: z.string().max(200),
  totalCents: z.number().int().nonnegative(),
});

export const QuickBooksEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("needs_owner"),
    causeKey: z.string().min(1).max(120),
    cause: z.enum(CAUSES),
    name: z.string().max(200).nullish(),
    detail: z.string().max(500).nullish(),
    invoice: InvoiceRefSchema,
    actionUrl: z.string().url().max(500),
  }),
  z.object({
    kind: z.literal("resolved"),
    invoiceId: z.string().uuid(),
    part: z.enum(["invoice", "payment"]).optional(),
  }),
]);

export type QuickBooksResolvedPart = "invoice" | "payment";

/** Payment holds are always payment_rejected; every other cause is the invoice's. */
const PAYMENT_CAUSE: QuickBooksCause = "payment_rejected";

const inPart = (
  cause: QuickBooksCause | undefined,
  part: QuickBooksResolvedPart | undefined,
): boolean => {
  if (!part) return true;
  return part === "payment" ? cause === PAYMENT_CAUSE : cause !== PAYMENT_CAUSE;
};

export type QuickBooksEvent = z.infer<typeof QuickBooksEventSchema>;

export type RecordQuickBooksEventResult =
  | { status: "recorded"; taskId: string }
  | { status: "updated"; taskId: string }
  | { status: "duplicate"; taskId: string }
  | { status: "resolved"; count: number }
  | { status: "skipped"; reason: "no_provider_thread" };

export const OPEN_STATUSES = [
  "open",
  "processing",
  "awaiting_outcome",
] as const;
export const CAUSE_PATH = ["quickbooksCauseKey"];
/** An item lists at most this many invoices; the preview names them all. */
const MAX_INVOICES = 20;

type TaskMetadata = {
  quickbooksCauseKey: string;
  cause: QuickBooksCause;
  name: string | null;
  detail: string | null;
  invoices: QuickBooksInvoiceRef[];
  actionUrl: string;
};

const readInvoices = (
  metadata: Prisma.JsonValue | null,
): QuickBooksInvoiceRef[] => {
  const list = (metadata as { invoices?: unknown } | null)?.invoices;
  if (!Array.isArray(list)) return [];
  return list.flatMap((row) => {
    const parsed = InvoiceRefSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
};

export async function providerThreadId(
  tenantId: string,
): Promise<string | null> {
  const existing = await prisma.conversation.findFirst({
    where: { tenantId, mode: "provider_dm", active: true },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true },
  });
  if (existing) return existing.id;
  const actor = await findTenantProviderActor(tenantId);
  if (!actor) return null;
  try {
    return await ensureProviderThread({
      tenantId,
      providerActorId: actor.id,
      providerPhoneE164: actor.phoneE164,
    });
  } catch {
    return null;
  }
}

export const lockCause = (
  tx: Prisma.TransactionClient,
  tenantId: string,
  causeKey: string,
) =>
  tx.$executeRaw(
    PrismaNs.sql`SELECT pg_advisory_xact_lock(hashtext(${`quickbooks-event:${tenantId}:${causeKey}`}))`,
  );

async function recordNeedsOwner(
  tenantId: string,
  event: Extract<QuickBooksEvent, { kind: "needs_owner" }>,
): Promise<RecordQuickBooksEventResult> {
  const language = await loadProviderPreferredLanguage(tenantId);
  const conversationId = await providerThreadId(tenantId);
  if (!conversationId) {
    logger.info("quickbooks_event.no_provider_thread", { tenantId });
    return { status: "skipped", reason: "no_provider_thread" };
  }
  const result = await prisma.$transaction(async (tx) => {
    await lockCause(tx, tenantId, event.causeKey);
    const open = await tx.inboxTask.findFirst({
      where: {
        tenantId,
        kind: QUICKBOOKS_SYNC_KIND,
        status: { in: [...OPEN_STATUSES] },
        metadata: { path: CAUSE_PATH, equals: event.causeKey },
      },
      select: { id: true, metadata: true },
    });
    const invoices = readInvoices(open?.metadata ?? null);
    if (open && invoices.some((row) => row.id === event.invoice.id)) {
      return { status: "duplicate" as const, taskId: open.id, body: null };
    }
    const nextInvoices = [...invoices, event.invoice].slice(-MAX_INVOICES);
    const copy = quickBooksTaskCopy({
      language,
      cause: event.cause,
      name: event.name ?? null,
      detail: event.detail ?? null,
      invoices: nextInvoices,
    });
    const metadata: TaskMetadata = {
      quickbooksCauseKey: event.causeKey,
      cause: event.cause,
      name: event.name ?? null,
      detail: event.detail ?? null,
      invoices: nextInvoices,
      actionUrl: event.actionUrl,
    };
    if (open) {
      await tx.inboxTask.update({
        where: { id: open.id },
        data: {
          title: copy.title,
          preview: copy.preview,
          metadata: metadata as unknown as Prisma.InputJsonValue,
        },
      });
      return {
        status: "updated" as const,
        taskId: open.id,
        body: copy.preview,
      };
    }
    const spine = await tx.conversationEvent.create({
      data: {
        tenantId,
        conversationId,
        kind: "status_change",
        summary: copy.preview,
        metadata: {
          kind: "quickbooks_sync",
          quickbooksCauseKey: event.causeKey,
          invoiceId: event.invoice.id,
          entityKind: "invoice",
          entityId: event.invoice.id,
        } as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    const task = await tx.inboxTask.create({
      data: {
        tenantId,
        kind: QUICKBOOKS_SYNC_KIND,
        status: "open",
        title: copy.title,
        preview: copy.preview,
        referencedConversationId: conversationId,
        sourceConversationEventId: spine.id,
        metadata: metadata as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return { status: "recorded" as const, taskId: task.id, body: copy.preview };
  });
  // The timeline row is fail-soft and written after the task commits.
  if (result.body) {
    await recordTaskEvent({
      tenantId,
      taskId: result.taskId,
      kind: "external_outcome",
      body: result.body,
      metadata: {
        quickbooksCauseKey: event.causeKey,
        invoiceId: event.invoice.id,
      },
    });
  }
  return { status: result.status, taskId: result.taskId };
}

/** The invoice went: it leaves every open item of its part; an item with none left is resolved. */
async function recordResolved(
  tenantId: string,
  invoiceId: string,
  part?: QuickBooksResolvedPart,
): Promise<RecordQuickBooksEventResult> {
  const language = await loadProviderPreferredLanguage(tenantId);
  const open = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      kind: QUICKBOOKS_SYNC_KIND,
      status: { in: [...OPEN_STATUSES] },
    },
    select: { id: true, metadata: true },
    take: 200,
  });
  let resolved = 0;
  for (const task of open) {
    const invoices = readInvoices(task.metadata);
    if (!invoices.some((row) => row.id === invoiceId)) continue;
    const metadata = task.metadata as unknown as TaskMetadata;
    if (!inPart(metadata.cause, part)) continue;
    // Under the cause's lock, re-read: a needs_owner for another invoice on
    // the same cause could otherwise write back the list read before this
    // resolve and put the invoice back on the item for good.
    const done = await prisma.$transaction(async (tx) => {
      await lockCause(tx, tenantId, metadata.quickbooksCauseKey);
      const current = await tx.inboxTask.findFirst({
        where: { id: task.id, status: { in: [...OPEN_STATUSES] } },
        select: { id: true, metadata: true },
      });
      if (!current) return false;
      const fresh = current.metadata as unknown as TaskMetadata;
      const listed = readInvoices(current.metadata);
      if (!listed.some((row) => row.id === invoiceId)) return false;
      const left = listed.filter((row) => row.id !== invoiceId);
      if (left.length === 0) {
        await tx.inboxTask.update({
          where: { id: task.id },
          data: {
            status: "resolved",
            resolvedAt: new Date(),
            metadata: {
              ...fresh,
              invoices: [],
            } as unknown as Prisma.InputJsonValue,
          },
        });
        return true;
      }
      const copy = quickBooksTaskCopy({
        language,
        cause: fresh.cause,
        name: fresh.name,
        detail: fresh.detail,
        invoices: left,
      });
      await tx.inboxTask.update({
        where: { id: task.id },
        data: {
          title: copy.title,
          preview: copy.preview,
          metadata: {
            ...fresh,
            invoices: left,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      return false;
    });
    if (done) resolved += 1;
  }
  return { status: "resolved", count: resolved };
}

export async function recordQuickBooksEvent(
  tenantId: string,
  event: QuickBooksEvent,
): Promise<RecordQuickBooksEventResult> {
  if (event.kind === "resolved")
    return recordResolved(tenantId, event.invoiceId, event.part);
  return recordNeedsOwner(tenantId, event);
}
