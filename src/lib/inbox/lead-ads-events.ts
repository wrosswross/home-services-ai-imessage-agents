// Meta lead ads events Village sends here:
// - stopped: a connected Page stopped sending leads. One lead_ads_disconnected
//   Needs You item and one owner text per stop (the idempotency key names the
//   stop). The text waits for the owner's daytime hours when it arrives at
//   night; sweep-open-loops sends it then. The daily digest nudges the item
//   like any other open item.
// - reconnected / disconnected: closes the open item. No text.
// - form_box_unknown: one lead_ads_form_check item per form whose texting box
//   Village couldn't read, so its leads go to the owner to call. No text: the
//   lead's own owner text already said so.
// Village owns the connection; comms only records and tells the owner.

import type { InboxTaskKind, Prisma } from "@prisma/client";
import { Prisma as PrismaNs } from "@prisma/client";
import { z } from "zod";

import { isWithinProactiveSendHours } from "@/lib/delivery/proactive-sms-budget";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import { recordTaskEvent } from "@/lib/inbox/task-events";
import {
  leadAdsFormCheckTask,
  leadAdsStoppedTask,
  leadAdsStoppedText,
} from "@/lib/lead-ads/lead-ads-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const LEAD_ADS_DISCONNECTED_KIND = "lead_ads_disconnected" as const;
export const LEAD_ADS_FORM_CHECK_KIND = "lead_ads_form_check" as const;

const STOP_REASONS = [
  "signed_out",
  "app_removed",
  "permission_missing",
  "page_access_lost",
  "leads_access_blocked",
  "data_access_expired",
] as const;

const httpsUrl = z
  .string()
  .url()
  .max(500)
  .refine(
    (u) => u.startsWith("https://") || u.startsWith("http://localhost"),
    "https only",
  );

export const LeadAdsEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stopped"),
    idempotencyKey: z.string().min(1).max(200),
    pageName: z.string().max(200),
    reason: z.enum(STOP_REASONS),
    connectorName: z.string().max(200).nullish(),
    connectorEmailed: z.boolean(),
    stoppedAt: z.string().datetime(),
    drawerUrl: httpsUrl,
  }),
  z.object({
    kind: z.literal("reconnected"),
    idempotencyKey: z.string().min(1).max(200),
    pageName: z.string().max(200),
  }),
  z.object({
    kind: z.literal("disconnected"),
    idempotencyKey: z.string().min(1).max(200),
    pageName: z.string().max(200),
  }),
  z.object({
    kind: z.literal("form_box_unknown"),
    idempotencyKey: z.string().min(1).max(200),
    pageName: z.string().max(200),
    formName: z.string().min(1).max(200),
    drawerUrl: httpsUrl,
  }),
]);

export type LeadAdsEvent = z.infer<typeof LeadAdsEventSchema>;

export type RecordLeadAdsEventResult =
  | { status: "recorded"; taskId: string; texted?: boolean }
  | { status: "duplicate"; taskId: string }
  | { status: "resolved"; count: number }
  | { status: "skipped"; reason: "no_provider_thread" };

const KEY_PATH = ["leadAdsEventKey"];

async function providerThreadId(tenantId: string): Promise<string | null> {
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

async function lockKey(
  tx: Prisma.TransactionClient,
  tenantId: string,
  key: string,
) {
  await tx.$executeRaw(
    PrismaNs.sql`SELECT pg_advisory_xact_lock(hashtext(${`lead-ads-event:${tenantId}:${key}`}))`,
  );
}

/**
 * One task per idempotency key, written with its ConversationEvent in one
 * transaction under an advisory lock, so a replay or a race never opens two.
 */
async function createKeyedTask(args: {
  tenantId: string;
  kind: InboxTaskKind;
  key: string;
  title: string;
  preview: string;
  summary: string;
  metadata: Record<string, unknown>;
}): Promise<{ taskId: string; created: boolean } | null> {
  const where = {
    tenantId: args.tenantId,
    kind: args.kind,
    metadata: { path: KEY_PATH, equals: args.key },
  };
  const found = await prisma.inboxTask.findFirst({
    where,
    select: { id: true },
  });
  if (found) return { taskId: found.id, created: false };

  const conversationId = await providerThreadId(args.tenantId);
  if (!conversationId) return null;

  const result = await prisma.$transaction(async (tx) => {
    await lockKey(tx, args.tenantId, args.key);
    const raced = await tx.inboxTask.findFirst({ where, select: { id: true } });
    if (raced) return { taskId: raced.id, created: false };
    const event = await tx.conversationEvent.create({
      data: {
        tenantId: args.tenantId,
        conversationId,
        kind: "status_change",
        summary: args.summary.slice(0, 500),
        metadata: {
          kind: `lead_ads_${args.kind}`,
          leadAdsEventKey: args.key,
        } as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    const task = await tx.inboxTask.create({
      data: {
        tenantId: args.tenantId,
        kind: args.kind,
        status: "open",
        title: args.title.slice(0, 200),
        preview: args.preview.slice(0, 500),
        referencedConversationId: conversationId,
        sourceConversationEventId: event.id,
        metadata: {
          leadAdsEventKey: args.key,
          ...args.metadata,
        } as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return { taskId: task.id, created: true };
  });
  if (result.created) {
    await recordTaskEvent({
      tenantId: args.tenantId,
      taskId: result.taskId,
      kind: "external_outcome",
      body: args.preview.slice(0, 500),
      metadata: { leadAdsEventKey: args.key },
    });
  }
  return result;
}

/**
 * Sends a stopped item's owner text once, inside the owner's daytime hours.
 * Claimed on the task first (ownerTextSentAt), so two sweeps never text twice.
 */
export async function sendPendingLeadAdsText(
  tenantId: string,
  taskId: string,
  deps: {
    notify?: typeof notifyProvider;
    inHours?: typeof isWithinProactiveSendHours;
  } = {},
): Promise<boolean> {
  const task = await prisma.inboxTask.findFirst({
    where: {
      id: taskId,
      tenantId,
      kind: LEAD_ADS_DISCONNECTED_KIND,
      status: { in: ["open", "processing"] },
    },
    select: { id: true, metadata: true, referencedConversationId: true },
  });
  const meta = (task?.metadata ?? {}) as Record<string, unknown>;
  if (!task || typeof meta.ownerText !== "string" || meta.ownerTextSentAt)
    return false;
  if (!(await (deps.inHours ?? isWithinProactiveSendHours)(tenantId)))
    return false;

  const sentAt = new Date().toISOString();
  const claimed = await prisma.inboxTask.updateMany({
    where: {
      id: task.id,
      tenantId,
      metadata: { path: ["ownerTextSentAt"], equals: PrismaNs.JsonNull },
    },
    data: {
      metadata: { ...meta, ownerTextSentAt: sentAt } as Prisma.InputJsonValue,
    },
  });
  if (claimed.count === 0) return false;
  const result = await (deps.notify ?? notifyProvider)({
    tenantId,
    message: meta.ownerText,
  });
  if (!result.ok) {
    logger.error("lead_ads.owner_text_failed", {
      tenantId,
      taskId,
      reason: result.reason,
    });
    // Give the claim back so the next sweep tries again.
    await prisma.inboxTask.updateMany({
      where: { id: task.id, tenantId },
      data: {
        metadata: { ...meta, ownerTextSentAt: null } as Prisma.InputJsonValue,
      },
    });
    return false;
  }
  return true;
}

/** Open lead ads items whose owner text still waits for daytime hours. */
export async function findPendingLeadAdsTexts(
  tenantId: string,
): Promise<string[]> {
  const rows = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      kind: LEAD_ADS_DISCONNECTED_KIND,
      status: { in: ["open", "processing"] },
      metadata: { path: ["ownerTextSentAt"], equals: PrismaNs.JsonNull },
    },
    select: { id: true, metadata: true },
    take: 5,
  });
  return rows
    .filter(
      (r) =>
        typeof (r.metadata as Record<string, unknown> | null)?.ownerText ===
        "string",
    )
    .map((r) => r.id);
}

async function resolveOpen(
  tenantId: string,
  kind: InboxTaskKind,
): Promise<number> {
  const res = await prisma.inboxTask.updateMany({
    where: {
      tenantId,
      kind,
      status: { in: ["open", "processing", "awaiting_outcome"] },
    },
    data: { status: "resolved", resolvedAt: new Date() },
  });
  return res.count;
}

export async function recordLeadAdsEvent(
  tenantId: string,
  event: LeadAdsEvent,
  deps: Parameters<typeof sendPendingLeadAdsText>[2] = {},
): Promise<RecordLeadAdsEventResult> {
  if (event.kind === "reconnected" || event.kind === "disconnected") {
    const count = await resolveOpen(tenantId, LEAD_ADS_DISCONNECTED_KIND);
    return { status: "resolved", count };
  }

  const language = await loadProviderPreferredLanguage(tenantId);

  if (event.kind === "form_box_unknown") {
    const copy = leadAdsFormCheckTask({ language, formName: event.formName });
    const result = await createKeyedTask({
      tenantId,
      kind: LEAD_ADS_FORM_CHECK_KIND,
      key: event.idempotencyKey,
      title: copy.title,
      preview: copy.preview,
      summary: copy.preview,
      metadata: {
        pageName: event.pageName,
        formName: event.formName,
        actionUrl: event.drawerUrl,
      },
    });
    if (!result) return { status: "skipped", reason: "no_provider_thread" };
    return result.created
      ? { status: "recorded", taskId: result.taskId }
      : { status: "duplicate", taskId: result.taskId };
  }

  const input = {
    language,
    pageName: event.pageName,
    reason: event.reason,
    connectorName: event.connectorName ?? null,
    connectorEmailed: event.connectorEmailed,
    drawerUrl: event.drawerUrl,
  };
  const copy = leadAdsStoppedTask(input);
  const result = await createKeyedTask({
    tenantId,
    kind: LEAD_ADS_DISCONNECTED_KIND,
    key: event.idempotencyKey,
    title: copy.title,
    preview: copy.preview,
    summary: copy.preview,
    metadata: {
      pageName: event.pageName,
      reason: event.reason,
      stoppedAt: event.stoppedAt,
      connectorName: event.connectorName ?? null,
      actionUrl: event.drawerUrl,
      ownerText: leadAdsStoppedText(input),
      ownerTextSentAt: null,
    },
  });
  if (!result) {
    logger.info("lead_ads.no_provider_thread", { tenantId });
    return { status: "skipped", reason: "no_provider_thread" };
  }
  if (!result.created) return { status: "duplicate", taskId: result.taskId };
  const texted = await sendPendingLeadAdsText(tenantId, result.taskId, deps);
  return { status: "recorded", taskId: result.taskId, texted };
}
