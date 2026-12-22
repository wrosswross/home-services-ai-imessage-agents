import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { executeCcProviderHandoff } from "@/lib/inbox/cc-provider-handoff";
import {
  loadConversationCustomerFocus,
  refreshConversationFocusFromMessage,
} from "@/lib/inbox/conversation-customer-focus";
import { forwardEmailThreadToProvider } from "@/lib/inbox/forward-email-thread";
import { loadProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { resolveCustomerEmailThread } from "@/lib/inbox/resolve-customer-email-thread";
import { setThreadEmailCcPreference } from "@/lib/inbox/queries";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";

export const shareEmailThreadWithProvider = createTool({
  name: "share_email_thread_with_provider",
  description:
    "Share a customer email conversation with the provider. " +
    "Use cc_on_thread when they ask to join the thread, be CC'd, or see emails going forward: " +
    "Village reply-alls with a warm intro and copies the provider. " +
    "Use forward_transcript when they ask to forward the chain or see the full history now: " +
    "Village emails them a plain-text transcript. " +
    "On linked Needs You threads, omit customerIdentifier to use the active customer.",
  parameters: z.object({
    mode: z
      .enum(["cc_on_thread", "forward_transcript"])
      .describe(
        "cc_on_thread adds provider to the live email thread; forward_transcript sends a one-time copy",
      ),
    customerIdentifier: z
      .string()
      .optional()
      .describe("Customer name; omit when Active customer thread is set"),
    conversationId: z
      .string()
      .uuid()
      .optional()
      .describe("Customer email thread id when known"),
  }),
  handler: async ({ mode, customerIdentifier, conversationId }, _opts): Promise<string> => {
    const ctx = requireCtx();

    if (customerIdentifier) {
      await refreshConversationFocusFromMessage(
        ctx.conversationId,
        ctx.tenantId,
        customerIdentifier,
      );
    }

    const [activeCustomer, focus, providerLanguage] = await Promise.all([
      loadProviderActiveCustomerContext(ctx.conversationId, ctx.tenantId),
      loadConversationCustomerFocus(ctx.conversationId, ctx.tenantId),
      loadProviderPreferredLanguage(ctx.tenantId, ctx.conversationId),
    ]);

    const resolved = await resolveCustomerEmailThread({
      tenantId: ctx.tenantId,
      conversationId,
      customerIdentifier,
      activeCustomer,
      focus,
    });

    if (!resolved.ok) {
      return resolved.message;
    }

    const { thread } = resolved;

    logger.info("share_email_thread_with_provider", {
      tenantId: ctx.tenantId,
      providerConversationId: ctx.conversationId,
      threadId: thread.threadId,
      mode,
      customerActorId: thread.customerActorId,
    });

    if (mode === "forward_transcript") {
      const forwardResult = await forwardEmailThreadToProvider({
        tenantId: ctx.tenantId,
        threadId: thread.threadId,
        customerDisplayName: thread.customerDisplayName,
        subject: thread.subject,
      });

      if (!forwardResult.ok) {
        if (forwardResult.reason === "no_provider_email") {
          return providerLanguage === "es"
            ? "No tengo tu correo en el perfil. Agrégalo en ajustes para reenviarte el hilo."
            : providerLanguage === "uk"
              ? "У профілі немає твоєї пошти. Додай її в налаштуваннях, щоб я міг надіслати ланцюжок."
              : "I don't have your email on file. Add it in settings so I can forward the thread.";
        }
        return providerLanguage === "es"
          ? "No pude reenviarte el hilo ahora. Intenta de nuevo en un momento."
          : providerLanguage === "uk"
            ? "Не вдалося надіслати ланцюжок. Спробуй ще раз за хвилину."
            : "Couldn't forward the thread right now. Try again in a moment.";
      }

      return providerLanguage === "es"
        ? `Te envié por correo el hilo completo con ${thread.customerDisplayName}.`
        : providerLanguage === "uk"
          ? `Надіслав повний ланцюжок листів з ${thread.customerDisplayName} на твою пошту.`
          : `Emailed you the full thread with ${thread.customerDisplayName}. Check your inbox.`;
    }

    const ccPref = await setThreadEmailCcPreference(
      ctx.tenantId,
      thread.threadId,
      true,
    );
    if (!ccPref) {
      return providerLanguage === "es"
        ? "No encontré ese hilo de correo."
        : providerLanguage === "uk"
          ? "Не знайшов цей email-ланцюжок."
          : "Couldn't find that email thread.";
    }

    const handoffResult = await executeCcProviderHandoff({
      tenantId: ctx.tenantId,
      threadId: thread.threadId,
    });

    if (!handoffResult.ok) {
      if (handoffResult.reason === "no_provider_email") {
        return providerLanguage === "es"
          ? "No tengo tu correo en el perfil. Agrégalo en ajustes para unirte al hilo."
          : providerLanguage === "uk"
            ? "У профілі немає твоєї пошти. Додай її в налаштуваннях, щоб приєднатися до ланцюжка."
            : "I don't have your email on file. Add it in settings so I can CC you on the thread.";
      }
      if (handoffResult.reason === "no_reply_target") {
        return providerLanguage === "es"
          ? `${thread.customerDisplayName} aún no tiene un correo entrante al que responder.`
          : providerLanguage === "uk"
            ? `У ${thread.customerDisplayName} ще немає вхідного листа для відповіді.`
            : `${thread.customerDisplayName}'s thread doesn't have an inbound email to reply to yet.`;
      }
      return providerLanguage === "es"
        ? "Guardé la preferencia de CC, pero no pude enviar la intro ahora. Intenta de nuevo."
        : providerLanguage === "uk"
          ? "Налаштування CC збережено, але intro не надіслано. Спробуй ще раз."
          : "Saved your CC preference, but couldn't send the intro email right now. Try again in a moment.";
    }

    if (handoffResult.alreadySent) {
      return providerLanguage === "es"
        ? `Ya estás en copia en el hilo de correo con ${thread.customerDisplayName}.`
        : providerLanguage === "uk"
          ? `Ти вже в копії листування з ${thread.customerDisplayName}.`
          : `You're already CC'd on ${thread.customerDisplayName}'s email thread. Future replies will include you.`;
    }

    return providerLanguage === "es"
      ? `Te agregué al hilo de correo con ${thread.customerDisplayName} con una intro. Revisa tu bandeja y verás los mensajes siguientes en copia.`
      : providerLanguage === "uk"
        ? `Додав тебе до листування з ${thread.customerDisplayName} з коротким intro. Далі ти будеш у копії.`
        : `Added you to ${thread.customerDisplayName}'s email thread with a warm intro. You'll be CC'd on messages going forward.`;
  },
});
