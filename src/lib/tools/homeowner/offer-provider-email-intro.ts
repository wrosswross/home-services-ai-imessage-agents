import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { normalizeEmail } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import {
  loadLinkedProviderProfileId,
  resolveProviderProfileId,
} from "@/lib/tools/homeowner/provider-link";

// Preferred path when a homeowner wants to reach the provider by email: instead
// of handing out the provider's address immediately, we collect the homeowner's
// email and ask the provider to email THEM with context. This keeps the
// introduction warm and gives the provider control of first contact. Only fall
// back to get_provider_email if the homeowner insists on the direct address.
export const offerProviderEmailIntro = createTool({
  name: "offer_provider_email_intro",
  description:
    "Tee up an email introduction: collect the homeowner's email and ask the provider to email them " +
    "directly with context. Use this FIRST when the homeowner wants to email the provider or be " +
    "contacted by email. Requires the homeowner's email address (ask for it first). The provider gets " +
    "notified in their Inbox and by text. Only use get_provider_email instead if the homeowner insists " +
    "on the provider's own address.",
  parameters: z.object({
    customerEmail: z
      .string()
      .email()
      .describe("The homeowner's email address, exactly as they provided it"),
    contextNote: z
      .string()
      .optional()
      .describe("Short summary of what the homeowner wants the provider to email them about"),
    providerProfileId: z
      .string()
      .uuid()
      .optional()
      .describe("Provider profile id; omit on linked threads/groups to use the conversation tenant"),
  }),
  handler: async (
    { customerEmail: rawCustomerEmail, contextNote, providerProfileId: inputId },
    _opts,
  ): Promise<string> => {
    const ctx = requireCtx();
    const customerEmail = normalizeEmail(rawCustomerEmail);

    const linkedProviderProfileId = await loadLinkedProviderProfileId(ctx.conversationId);
    const providerProfileId = resolveProviderProfileId(
      inputId,
      ctx.tenantId,
      linkedProviderProfileId,
    );

    const actor = await prisma.actor.findUnique({
      where: { id: ctx.actorId },
      select: { firstName: true, lastName: true, email: true },
    });
    const customerName =
      [actor?.firstName, actor?.lastName].filter(Boolean).join(" ") || "A homeowner";

    // Best-effort: remember the email on the homeowner actor for future turns.
    // actor.email is unique, so a collision (e.g. shared family email) must not
    // break the intro - the notification is what matters.
    if (!actor?.email) {
      try {
        await prisma.actor.update({
          where: { id: ctx.actorId },
          data: { email: customerEmail },
        });
      } catch (err) {
        logger.warn("email_intro.actor_email_update_failed", {
          actorId: ctx.actorId,
          reason: err instanceof Error ? err.message : "unknown",
        });
      }
    }

    const businessRows = await prisma.$queryRaw<Array<{ business_name: string | null }>>(
      Prisma.sql`
        SELECT business_name FROM public.provider_profiles WHERE id = ${providerProfileId}::uuid LIMIT 1
      `,
    );
    const businessName = businessRows[0]?.business_name ?? "your provider";

    const detail = contextNote?.trim() ?? "";
    const preview =
      `${customerName} would like an email from you at ${customerEmail}.` +
      (detail ? ` Re: ${detail}` : "");

    logger.info("email_intro.requested", {
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      actorId: ctx.actorId,
      providerProfileId,
    });

    const taskResult = await createInboxTask({
      tenantId: providerProfileId,
      kind: "callback_requested",
      title: `Email ${customerName}`,
      preview,
      referencedConversationId: ctx.conversationId,
      subjectActorId: ctx.actorId,
      metadata: {
        trigger: "offer_provider_email_intro",
        customerName,
        customerEmail,
      },
    });

    if (!taskResult.ok) {
      logger.warn("email_intro.inbox_task_failed", {
        providerProfileId,
        reason: taskResult.reason,
      });
      return (
        "I couldn't set up that introduction right now. " +
        "Please try again in a moment."
      );
    }

    const notifyResult = await notifyProvider({
      tenantId: providerProfileId,
      message:
        `${customerName} would like you to email them${detail ? ` about ${detail}` : ""}. ` +
        `Their email: ${customerEmail}`,
      sourceConversationId: ctx.conversationId,
      pendingFacts: {
        referencedConversationId: ctx.conversationId,
        customerActorId: ctx.actorId,
        active_customer_name: customerName,
        active_customer_email: customerEmail,
        active_customer_summary: detail || preview,
        conversation_focus_customer_actor_id: ctx.actorId,
        conversation_focus_customer_name: customerName,
      },
    });

    if (!notifyResult.ok) {
      logger.warn("email_intro.notify_failed", {
        providerProfileId,
        reason: notifyResult.reason,
      });
      return (
        `${businessName} will see your email request in their Village Inbox and reach out to ${customerEmail}. ` +
        "I couldn't send them a text ping right now, but the request is queued for them there."
      );
    }

    return `${businessName} has been notified and will email you at ${customerEmail} shortly.`;
  },
});
