import { requireCtx } from "@/lib/context";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import {
  formatNotifyDetail,
  localizeProviderCopy,
} from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { translateOutboundMessage } from "@/lib/locale/translate-message";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type NotifyAvailabilityInquiryInput = {
  providerProfileId: string;
  dateLabel: string;
  dateIso: string;
  inquiryNote?: string;
  slotsSummary?: string;
};

export type NotifyAvailabilityInquiryResult =
  | { ok: true; taskId: string; smsSent: boolean; taskCreated: boolean }
  | { ok: false; reason: string };

/** Create a Needs You task and ping the provider when a homeowner asks about availability. */
export async function notifyAvailabilityInquiry(
  input: NotifyAvailabilityInquiryInput,
): Promise<NotifyAvailabilityInquiryResult> {
  const ctx = requireCtx();

  const actor = await prisma.actor.findUnique({
    where: { id: ctx.actorId },
    select: { firstName: true, lastName: true },
  });
  const customerName =
    [actor?.firstName, actor?.lastName].filter(Boolean).join(" ") || "A homeowner";

  const note = input.inquiryNote?.trim() ?? "";
  const slots = input.slotsSummary?.trim() ?? "";
  const previewParts = [
    `Availability on ${input.dateLabel}`,
    note,
    slots ? `Open slots: ${slots}` : "",
  ].filter(Boolean);
  const preview = previewParts.join(". ").slice(0, 500);

  const title = `Check availability for ${customerName}`;

  logger.info("availability.inquiry", {
    tenantId: ctx.tenantId,
    conversationId: ctx.conversationId,
    actorId: ctx.actorId,
    providerProfileId: input.providerProfileId,
    dateIso: input.dateIso,
    inquiryNote: note || undefined,
  });

  await reopenInboxTask({
    tenantId: input.providerProfileId,
    kind: "callback_requested",
    title,
    preview,
    referencedConversationId: ctx.conversationId,
    subjectActorId: ctx.actorId,
    reason: "new_customer_decision",
  });
  const taskResult = await createInboxTask({
    tenantId: input.providerProfileId,
    kind: "callback_requested",
    title,
    preview,
    referencedConversationId: ctx.conversationId,
    subjectActorId: ctx.actorId,
    metadata: {
      trigger: "availability_inquiry",
      customerName,
      dateIso: input.dateIso,
      dateLabel: input.dateLabel,
      inquiryNote: note || undefined,
      slotsSummary: slots || undefined,
    },
  });

  if (!taskResult.ok) {
    logger.warn("availability.inbox_task_failed", {
      providerProfileId: input.providerProfileId,
      reason: taskResult.reason,
    });
    return { ok: false, reason: taskResult.reason };
  }

  if (!taskResult.created) {
    return { ok: true, taskId: taskResult.taskId, smsSent: false, taskCreated: false };
  }

  const providerLanguage = await loadProviderPreferredLanguage(input.providerProfileId);
  const translatedNote =
    note && providerLanguage !== "en"
      ? await translateOutboundMessage({
          text: note,
          targetLanguage: providerLanguage,
          ctx,
          purpose: "provider_notify",
        })
      : note;
  const detailParts = [
    translatedNote ? formatNotifyDetail(translatedNote, providerLanguage) : "",
    slots ? ` (${input.dateLabel}: ${slots})` : ` (${input.dateLabel})`,
  ].filter(Boolean);

  const notifyResult = await notifyProvider({
    tenantId: input.providerProfileId,
    message: localizeProviderCopy("notify_availability_requested", providerLanguage, {
      name: customerName,
      detail: detailParts.join(""),
    }),
    sourceConversationId: ctx.conversationId,
    pendingFacts: {
      referencedConversationId: ctx.conversationId,
      customerActorId: ctx.actorId,
      active_customer_name: customerName,
      active_customer_summary: preview,
      conversation_focus_customer_actor_id: ctx.actorId,
      conversation_focus_customer_name: customerName,
    },
  });

  if (!notifyResult.ok) {
    logger.warn("availability.notify_failed", {
      providerProfileId: input.providerProfileId,
      reason: notifyResult.reason,
      taskId: taskResult.taskId,
    });
    return { ok: true, taskId: taskResult.taskId, smsSent: false, taskCreated: true };
  }

  return { ok: true, taskId: taskResult.taskId, smsSent: true, taskCreated: true };
}
