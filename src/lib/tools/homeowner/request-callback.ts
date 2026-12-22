import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  describeMoveForAgent,
  moveDirectChatToGroup,
} from "@/lib/delivery/move-direct-chat-to-group";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import {
  formatNotifyDetail,
  localizeProviderCopy,
} from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { translateOutboundMessage } from "@/lib/locale/translate-message";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import type { Ctx } from "@/lib/resolver";
import { resolveTenantCustomerName } from "@/lib/identity/customer-name";

const NULL_UUID = "00000000-0000-0000-0000-000000000000";

function callbackCustomerActorId(ctx: Ctx): string {
  const homeowner = ctx.participants.find(
    (participant) => participant.role === "homeowner",
  );
  if (homeowner) return homeowner.actorId;
  // Never pick a provider-role roster entry as the customer.
  return ctx.actorId;
}

function resolveProviderProfileId(
  inputId: string | undefined,
  tenantId: string,
  linkedProviderProfileId: string | null,
): string {
  if (linkedProviderProfileId) return linkedProviderProfileId;
  if (inputId && inputId !== NULL_UUID) return inputId;
  return tenantId;
}

async function loadLinkedProviderProfileId(
  conversationId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ linked_provider_profile_id: string | null }>>(
    Prisma.sql`
      SELECT linked_provider_profile_id
      FROM comms.conversations
      WHERE id = ${conversationId}::uuid
      LIMIT 1
    `,
  );
  return rows[0]?.linked_provider_profile_id ?? null;
}

export const requestCallback = createTool({
  name: "request_callback",
  description:
    "Reach the provider privately, in their own Village thread: Needs You Inbox task plus a Village text. " +
    "In a customer group this is how you ask the provider anything, even when they are in the group: " +
    "questions to the provider never go in front of the customer. " +
    "Use when you need their judgment (exact price, take the job, lock a time) " +
    "or the group just lined up new work that is not on the books. " +
    "Pass a specific note with service, time if any, and the question. " +
    "On linked provider threads, providerProfileId defaults to the linked provider (ctx tenant).",
  parameters: z.object({
    providerProfileId: z
      .string()
      .uuid()
      .optional()
      .describe("Provider profile id; omit on linked threads to use the conversation tenant"),
    note: z.string().optional().describe("Brief description of what the homeowner needs"),
    taskKind: z
      .enum(["quote_requested", "callback_requested"])
      .optional()
      .describe("quote_requested when the homeowner accepted a quote; otherwise callback_requested"),
    customerAskedForPerson: z
      .boolean()
      .optional()
      .describe(
        "true when the customer asked to talk to a real person, the owner, or a human. " +
          "On a one-on-one thread that started with the business's own text, this also adds the owner to a group text with them.",
      ),
  }),
  handler: async (
    { providerProfileId: inputProfileId, note, taskKind, customerAskedForPerson },
    _opts,
  ): Promise<string> => {
    const ctx = requireCtx();

    const linkedProviderProfileId = await loadLinkedProviderProfileId(ctx.conversationId);
    const providerProfileId = resolveProviderProfileId(
      inputProfileId,
      ctx.tenantId,
      linkedProviderProfileId,
    );

    const customerActorId = callbackCustomerActorId(ctx);
    const participantName = ctx.participants
      .find((participant) => participant.actorId === customerActorId)
      ?.name?.trim();
    const customerName =
      participantName ||
      (await resolveTenantCustomerName({
        tenantId: providerProfileId,
        actorId: customerActorId,
      })) ||
      "A homeowner";

    const kind =
      taskKind ??
      (linkedProviderProfileId && note?.toLowerCase().includes("quote")
        ? "quote_requested"
        : linkedProviderProfileId
          ? "quote_requested"
          : "callback_requested");

    const businessRows = await prisma.$queryRaw<Array<{ business_name: string | null }>>(
      Prisma.sql`
        SELECT business_name FROM public.provider_profiles WHERE id = ${providerProfileId}::uuid LIMIT 1
      `,
    );
    const businessName = businessRows[0]?.business_name ?? "your provider";

    const detail = note?.trim() ?? "";
    const title =
      kind === "quote_requested"
        ? `Send ${customerName} a quote`
        : `Follow up with ${customerName}`;
    const preview =
      detail.length > 0
        ? detail.slice(0, 500)
        : kind === "quote_requested"
          ? "Homeowner requested a quote."
          : "Homeowner requested a callback.";

    logger.info("callback.requested", {
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      actorId: customerActorId,
      providerProfileId,
      kind,
      note,
    });

    await reopenInboxTask({
      tenantId: providerProfileId,
      kind,
      title,
      preview,
      referencedConversationId: ctx.conversationId,
      subjectActorId: customerActorId,
      reason: "new_customer_decision",
    });
    const taskResult = await createInboxTask({
      tenantId: providerProfileId,
      kind,
      title,
      preview,
      referencedConversationId: ctx.conversationId,
      subjectActorId: customerActorId,
      metadata: { trigger: "request_callback", customerName },
    });

    if (!taskResult.ok) {
      logger.warn("callback.inbox_task_failed", {
        providerProfileId,
        reason: taskResult.reason,
      });
      return (
        "I couldn't add this to the provider's inbox right now. " +
        "Please try again in a moment or contact the provider directly."
      );
    }

    const providerLanguage = await loadProviderPreferredLanguage(providerProfileId);
    const translatedDetail =
      detail && providerLanguage !== "en"
        ? await translateOutboundMessage({
            text: detail,
            targetLanguage: providerLanguage,
            ctx,
            purpose: "provider_notify",
          })
        : detail;
    const detailPart = translatedDetail
      ? formatNotifyDetail(
          translatedDetail.trim().replace(/\.+$/, ""),
          providerLanguage,
        )
      : "";

    const notifyResult = await notifyProvider({
      tenantId: providerProfileId,
      message:
        kind === "quote_requested"
          ? localizeProviderCopy("notify_quote_requested", providerLanguage, {
              name: customerName,
              detail: detailPart,
            })
          : localizeProviderCopy("notify_callback_requested", providerLanguage, {
              name: customerName,
              detail: detailPart,
            }),
      sourceConversationId: ctx.conversationId,
      pendingFacts: {
        referencedConversationId: ctx.conversationId,
        customerActorId,
        active_customer_name: customerName,
        active_customer_summary: detail || preview,
        conversation_focus_customer_actor_id: customerActorId,
        conversation_focus_customer_name: customerName,
      },
    });

    // The owner is relayed above either way; the group is on top of that.
    let moveNote = "";
    if (customerAskedForPerson && ctx.mode === "homeowner_dm") {
      try {
        moveNote = describeMoveForAgent(
          await moveDirectChatToGroup({
            conversationId: ctx.conversationId,
            trigger: "customer_asked_for_person",
          }),
        );
      } catch (err) {
        logger.warn("callback.move_to_group_failed", {
          conversationId: ctx.conversationId,
          err: String(err),
        });
      }
    }

    if (!notifyResult.ok) {
      logger.warn("callback.notify_failed", {
        providerProfileId,
        reason: notifyResult.reason,
        taskId: taskResult.taskId,
      });
      return (
        `${businessName} will see this in their Village Inbox under Needs You. ` +
        "I couldn't send a text ping right now, but the task is queued for them there." +
        moveNote
      );
    }

    return `${businessName} has been notified in Inbox and by text. They'll follow up shortly.${moveNote}`;
  },
});
