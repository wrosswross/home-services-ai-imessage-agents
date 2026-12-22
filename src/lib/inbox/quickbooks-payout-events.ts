// QuickBooks failures about Stripe payouts. Same shape as
// the invoice items in quickbooks-events.ts: one open quickbooks_sync Needs
// You item per cause, each new payout the cause holds joins that item, and a
// payout whose deposit went leaves every item it was on (an item left with
// none is resolved). The item lists payouts in metadata.payouts and keeps
// metadata.invoices empty, so invoice resolutions never touch it. No text.

import type { Prisma } from "@prisma/client";
import { z } from "zod";

import {
  CAUSE_PATH,
  lockCause,
  OPEN_STATUSES,
  providerThreadId,
  QUICKBOOKS_SYNC_KIND,
  type RecordQuickBooksEventResult,
} from "@/lib/inbox/quickbooks-events";
import { recordTaskEvent } from "@/lib/inbox/task-events";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  quickBooksPayoutTaskCopy,
  type QuickBooksPayoutCause,
  type QuickBooksPayoutRef,
} from "@/lib/quickbooks/quickbooks-payout-copy";

const PAYOUT_CAUSES = [
  "payout_not_itemized",
  "payout_to_check",
  "payout_failed",
  "deposit_account",
  "account_off",
  "deposit_rejected",
] as const satisfies readonly QuickBooksPayoutCause[];

const PayoutRefSchema = z.object({
  id: z.string().uuid(),
  arrivalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountCents: z.number().int(),
  toCheckCount: z.number().int().positive().optional(),
});

export const QuickBooksPayoutEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("payout_needs_owner"),
    causeKey: z.string().min(1).max(120),
    cause: z.enum(PAYOUT_CAUSES),
    name: z.string().max(200).nullish(),
    detail: z.string().max(500).nullish(),
    payout: PayoutRefSchema,
    actionUrl: z.string().url().max(500),
  }),
  z.object({ kind: z.literal("payout_resolved"), payoutId: z.string().uuid() }),
]);

export type QuickBooksPayoutEvent = z.infer<typeof QuickBooksPayoutEventSchema>;

/** An item lists at most this many payouts; the preview names them all. */
const MAX_PAYOUTS = 20;

type PayoutTaskMetadata = {
  quickbooksCauseKey: string;
  cause: QuickBooksPayoutCause;
  name: string | null;
  detail: string | null;
  invoices: [];
  payouts: QuickBooksPayoutRef[];
  actionUrl: string;
};

const readPayouts = (
  metadata: Prisma.JsonValue | null,
): QuickBooksPayoutRef[] => {
  const list = (metadata as { payouts?: unknown } | null)?.payouts;
  if (!Array.isArray(list)) return [];
  return list.flatMap((row) => {
    const parsed = PayoutRefSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
};

async function recordPayoutNeedsOwner(
  tenantId: string,
  event: Extract<QuickBooksPayoutEvent, { kind: "payout_needs_owner" }>,
): Promise<RecordQuickBooksEventResult> {
  const language = await loadProviderPreferredLanguage(tenantId);
  const conversationId = await providerThreadId(tenantId);
  if (!conversationId) {
    logger.info("quickbooks_payout_event.no_provider_thread", { tenantId });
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
    const payouts = readPayouts(open?.metadata ?? null);
    if (open && payouts.some((row) => row.id === event.payout.id)) {
      return { status: "duplicate" as const, taskId: open.id, body: null };
    }
    const nextPayouts = [...payouts, event.payout].slice(-MAX_PAYOUTS);
    const copy = quickBooksPayoutTaskCopy({
      language,
      cause: event.cause,
      name: event.name ?? null,
      detail: event.detail ?? null,
      payouts: nextPayouts,
    });
    const metadata: PayoutTaskMetadata = {
      quickbooksCauseKey: event.causeKey,
      cause: event.cause,
      name: event.name ?? null,
      detail: event.detail ?? null,
      invoices: [],
      payouts: nextPayouts,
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
          payoutId: event.payout.id,
          entityKind: "stripe_payout",
          entityId: event.payout.id,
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
  if (result.body) {
    await recordTaskEvent({
      tenantId,
      taskId: result.taskId,
      kind: "external_outcome",
      body: result.body,
      metadata: {
        quickbooksCauseKey: event.causeKey,
        payoutId: event.payout.id,
      },
    });
  }
  return { status: result.status, taskId: result.taskId };
}

/** The payout's deposit went: it leaves every open item; an item with none left is resolved. */
async function recordPayoutResolved(
  tenantId: string,
  payoutId: string,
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
    const payouts = readPayouts(task.metadata);
    if (!payouts.some((row) => row.id === payoutId)) continue;
    const left = payouts.filter((row) => row.id !== payoutId);
    const metadata = task.metadata as unknown as PayoutTaskMetadata;
    if (left.length === 0) {
      await prisma.inboxTask.update({
        where: { id: task.id },
        data: {
          status: "resolved",
          resolvedAt: new Date(),
          metadata: {
            ...metadata,
            payouts: [],
          } as unknown as Prisma.InputJsonValue,
        },
      });
      resolved += 1;
      continue;
    }
    const copy = quickBooksPayoutTaskCopy({
      language,
      cause: metadata.cause,
      name: metadata.name,
      detail: metadata.detail,
      payouts: left,
    });
    await prisma.inboxTask.update({
      where: { id: task.id },
      data: {
        title: copy.title,
        preview: copy.preview,
        metadata: {
          ...metadata,
          payouts: left,
        } as unknown as Prisma.InputJsonValue,
      },
    });
  }
  return { status: "resolved", count: resolved };
}

export async function recordQuickBooksPayoutEvent(
  tenantId: string,
  event: QuickBooksPayoutEvent,
): Promise<RecordQuickBooksEventResult> {
  if (event.kind === "payout_resolved")
    return recordPayoutResolved(tenantId, event.payoutId);
  return recordPayoutNeedsOwner(tenantId, event);
}
