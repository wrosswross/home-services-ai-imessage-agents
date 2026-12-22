// One inbound email, start to finish: drop duplicates, resolve who sent it,
// save it, route it to the right agent, and send the reply on the same thread.
// The text path is process-inbound.ts; this one mirrors it for email.

import { inngest } from "@/lib/inngest";
import { resolveContext } from "@/lib/resolver";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { prisma } from "@/lib/prisma";
import { SUPPORT_CC_EMAIL, LEAD_WELCOME_CC_EMAILS } from "@/lib/constants";
import { agentmailAdapter } from "@/lib/channels/agentmail/adapter";
import { agentmailGetFullMessage } from "@/lib/channels/agentmail/client";
import {
  formatReplyHtml,
  formatReplyText,
  buildSignatureBlock,
  buildSignatureText,
} from "@/lib/channels/agentmail/format-html";
import { getProviderPublicContact } from "@/lib/provider/provider-data";
import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { logger } from "@/lib/logger";
import { inboundReplyMaySend } from "@/lib/messaging/gate-customer-send";
import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { runHomeownerAgent } from "@/agents/homeowner/run";
import { runProviderAgent } from "@/agents/provider/run";
import { runSupportAgent } from "@/agents/support/run";
import { runWaitlistAgent } from "@/agents/waitlist/run";
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { runTeamGroupAgent } from "@/agents/team-group/run";
import { runParentAgent } from "@/agents/parent/run";
import {
  refreshDetectedConversationLanguage,
  loadCustomerPreferredLanguage,
  loadProviderPreferredLanguage,
} from "@/lib/locale/preferred-language";
import { finalizeTurn } from "@/lib/agents/finalize-turn";

export const processInboundEmail = inngest.createFunction(
  {
    id: "process-inbound-email",
    concurrency: [{ key: "event.data.agentmailThreadId", limit: 1 }],
    retries: 3,
  },
  { event: "comms/inbound.email" },
  async ({ event, step }) => {
    // ── 1. Idempotency ────────────────────────────────────────────────────────
    const existing = await step.run("dedupe-check", async () => {
      return prisma.message.findFirst({
        where: { agentmailMessageId: event.data.agentmailMessageId },
        select: { id: true },
      });
    });

    if (existing) {
      logger.info("inbound_email.duplicate_dropped", {
        agentmailMessageId: event.data.agentmailMessageId,
      });
      return { duplicate: true };
    }

    // ── 2. Fetch full message for extractedText ───────────────────────────────
    const fullMessage = await step.run("fetch-full-message", async () => {
      return agentmailGetFullMessage(event.data.inboxId, event.data.agentmailMessageId);
    });

    const extractedText =
      (fullMessage as { extractedText?: string | null }).extractedText ??
      event.data.bodyText;

    // ── 3. Resolve context ────────────────────────────────────────────────────
    const ctx = await step.run("resolve-context", async () => {
      return resolveContext({
        channel: "email",
        fromEmail: event.data.from,
        fromDisplayName: event.data.fromDisplayName,
        toEmails: event.data.to,
        ccEmails: event.data.cc,
        agentmailThreadId: event.data.agentmailThreadId,
        agentmailMessageId: event.data.agentmailMessageId,
        subject: event.data.subject,
        bodyText: event.data.bodyText,
        bodyHtml: event.data.bodyHtml,
        inReplyTo: event.data.inReplyTo,
        references: event.data.references,
        receivedAt: new Date(event.data.receivedAt),
      });
    });

    if (!ctx) {
      logger.info("inbound_email.dropped_no_context", {
        from: event.data.from,
        to: event.data.to,
      });
      return { dropped: true };
    }

    // ── 3b. "NEW!!!" reset command ────────────────────────────────────────────
    if (extractedText?.trim().toUpperCase() === "NEW!!!") {
      await step.run("reset-conversation", async () => {
        const cid = ctx.conversationId;
        await prisma.usageLedger.deleteMany({ where: { conversationId: cid } });
        await prisma.conversationContext.deleteMany({ where: { conversationId: cid } });
        const msgIds = await prisma.message.findMany({
          where: { conversationId: cid },
          select: { id: true },
        });
        const ids = msgIds.map((m) => m.id);
        if (ids.length > 0) {
          await prisma.messageAttachment.deleteMany({ where: { messageId: { in: ids } } });
          await prisma.transportLedger.deleteMany({ where: { messageId: { in: ids } } });
        }
        await prisma.message.deleteMany({ where: { conversationId: cid } });
        await prisma.conversationParticipant.deleteMany({ where: { conversationId: cid } });
        await prisma.conversation.delete({ where: { id: cid } });
        logger.info("inbound_email.conversation_reset", {
          conversationId: cid,
          from: event.data.from,
        });
      });

      await step.run("send-reset-ack", async () => {
        if (
          (ctx.mode === "homeowner_dm" || ctx.mode === "customer_group") &&
          !(await inboundReplyMaySend({
            tenantId: ctx.tenantId,
            messageType: "conversationResetAck",
            email: event.data.from,
          }))
        ) {
          return { status: "blocked" as const, messageId: "", error: "resolve_send_blocked" };
        }
        return agentmailAdapter.reply({
          inboxId: event.data.inboxId,
          messageId: event.data.agentmailMessageId,
          bodyText: "Conversation reset. Send your next message to start fresh.",
        });
      });
      return { reset: true };
    }

    // ── 4. Persist inbound message ────────────────────────────────────────────
    const inboundMsg = await step.run("persist-inbound", async () => {
      const msg = await prisma.message.create({
        data: {
          conversationId: ctx.conversationId,
          channel: "email",
          direction: "inbound",
          authorActorId: ctx.actorId,
          status: "received",
          body: extractedText,
          bodyText: event.data.bodyText,
          bodyHtml: event.data.bodyHtml,
          subject: event.data.subject,
          inReplyTo: event.data.inReplyTo,
          references: event.data.references,
          agentmailMessageId: event.data.agentmailMessageId,
          toolCalls: [],
        },
        select: { id: true },
      });

      // Persist attachment metadata with agentmail:// pseudo-URI
      for (const att of event.data.attachments) {
        await prisma.messageAttachment.create({
          data: {
            messageId: msg.id,
            storageUrl: `agentmail://${event.data.inboxId}/${event.data.agentmailMessageId}/${att.attachmentId}`,
            filename: att.filename,
            mimeType: att.contentType,
            sizeBytes: att.sizeBytes,
            exifStripped: false,
          },
        });
      }

      // Record inbound transport cost
      await prisma.transportLedger.create({
        data: {
          tenantId: ctx.tenantId,
          messageId: msg.id,
          channel: "email",
          direction: "inbound",
          provider: "agentmail",
          costMicros: BigInt(0),
          externalId: event.data.agentmailMessageId,
        },
      });

      return msg;
    });

    if (ctx.mode === "provider_dm" || ctx.mode === "homeowner_dm") {
      await step.run("refresh-language", async () => {
        await refreshDetectedConversationLanguage(ctx.conversationId, extractedText, {
          tenantId: ctx.tenantId,
          mode: ctx.mode === "provider_dm" ? "provider_dm" : "homeowner_dm",
        });
      });
    }

    // ── 4b. Inject attachment markers so the agent knows files were attached ──
    const attachments = event.data.attachments ?? [];
    let agentInput = extractedText;
    if (attachments.length > 0) {
      const markers = attachments.map((att: { attachmentId: string; filename: string; contentType: string; sizeBytes: number; inline: boolean }) => {
        const uri = `agentmail://${event.data.inboxId}/${event.data.agentmailMessageId}/${att.attachmentId}`;
        const isImage = att.contentType.startsWith("image/");
        return isImage
          ? `[image: ${uri}] (${att.filename})`
          : `[attachment: ${uri}] (${att.filename}, ${att.contentType})`;
      });
      agentInput = `${agentInput}\n${markers.join("\n")}`;
    }

    // ── 5. Generate reply ─────────────────────────────────────────────────────
    const agentResult = await step.run("generate-reply", async () => {
      if (ctx.isWaitlist) {
        return runWaitlistAgent(ctx, agentInput);
      }
      if (ctx.isSupport) {
        return runSupportAgent(ctx, agentInput);
      }
      if (ctx.mode === "homeowner_dm") {
        return runHomeownerAgent(ctx, agentInput);
      }
      if (ctx.mode === "provider_dm") {
        return runProviderAgent(ctx, agentInput, {
          meter: { runId: `email:${event.data.agentmailMessageId}`, source: "email" },
        });
      }
      if (ctx.mode === "parent_dm") {
        return runParentAgent(ctx, agentInput);
      }
      if (ctx.mode === "customer_group") {
        const { handleCustomerRescheduleConsent } = await import(
          "@/lib/calendar/handle-reschedule-consent"
        );
        const consent = await handleCustomerRescheduleConsent(
          ctx,
          agentInput,
          event.data.agentmailMessageId,
        );
        if (consent) return consent;

        // Email carries no group roster, so the group agent runs without one.
        return runCustomerGroupAgent(ctx, agentInput, {
          senderPhone: "",
          participants: [],
          groupId: event.data.agentmailThreadId,
          blooioMessageId: event.data.agentmailMessageId,
        });
      }
      if (ctx.mode === "team_group") {
        // Email carries no group roster, so the group agent runs without one.
        return runTeamGroupAgent(ctx, agentInput, {
          senderPhone: "",
          participants: [],
          groupId: event.data.agentmailThreadId,
          inboundTransportMessageId: event.data.agentmailMessageId,
        });
      }

      // No agent handles this mode over email, so stay silent.
      return { text: null, toolCalls: [] };
    });

    const toolCalls = agentResult?.toolCalls ?? [];
    let replyBody = agentResult?.text ? stripEmDashes(agentResult.text) : null;

    if (!replyBody && toolCalls.length > 0) {
      logger.warn("inbound_email.null_text_after_tools", {
        conversationId: ctx.conversationId,
        toolNames: toolCalls.map((tc) => tc.name),
      });

      const retryResult = await step.run("retry-after-tools", async () => {
        return callClaude({
          model: CLAUDE_MAIN_AGENT,
          system:
            "You are Village, a helpful assistant. You just called some tools but did not " +
            "write a reply to the user. Based on the conversation context, write a helpful, natural reply.",
          messages: [
            { role: "user", content: agentInput },
            {
              role: "assistant",
              content: toolCalls
                .map((tc) => `[Called ${tc.name}: ${JSON.stringify(tc.result).slice(0, 200)}]`)
                .join("\n"),
            },
            { role: "user", content: "Please respond to the user's original message." },
          ],
          ctx,
          purpose: "main_agent",
          maxTokens: 1024,
        });
      });

      replyBody = stripEmDashes(
        retryResult.content ?? "Thanks for reaching out! How can I help you today?",
      );
    }

    if (!replyBody) {
      logger.info("inbound_email.silent", { conversationId: ctx.conversationId });
      return { silent: true };
    }

    // ── 6. Build HTML reply with signature and determine CC ────────────────
    const { bodyHtml, bodyText, ccEmails } = await step.run("prepare-reply-envelope", async () => {
      const provider = await getProviderPublicContact(ctx.tenantId);

      const prefs = await prisma.providerPreferences.findUnique({
        where: { tenantId: ctx.tenantId },
        select: { notificationRouting: true },
      });
      const conversationCtx = await prisma.conversationContext.findUnique({
        where: { conversationId: ctx.conversationId },
        select: { collectedFacts: true },
      });

      const locale =
        ctx.mode === "homeowner_dm"
          ? await loadCustomerPreferredLanguage(ctx.tenantId, ctx.actorId, ctx.conversationId)
          : ctx.mode === "provider_dm"
            ? await loadProviderPreferredLanguage(ctx.tenantId, ctx.conversationId)
            : "en";

      const signatureFields = {
        businessName: provider?.businessName ?? "Village",
        phone: provider?.phone,
        bookingUrl: provider?.bookingUrl,
        locale,
      };

      const html = formatReplyHtml(replyBody!, buildSignatureBlock(signatureFields));
      const text = formatReplyText(replyBody!, buildSignatureText(signatureFields));

      // Support replies always CC avery@village.example.com; waitlist replies CC
      // the founders (the founder + Miles) so they stay in the loop on the thread they
      // were already CC'd on; normal replies use the provider's routing prefs.
      let cc: string[] | undefined;
      if (ctx.isSupport) {
        cc = [SUPPORT_CC_EMAIL];
      } else if (ctx.isWaitlist) {
        cc = LEAD_WELCOME_CC_EMAILS;
      } else {
        const ccOverride = (() => {
          const facts = conversationCtx?.collectedFacts;
          if (!facts || typeof facts !== "object") return null;
          const inboxEmail = (facts as Record<string, unknown>).inboxEmail;
          if (!inboxEmail || typeof inboxEmail !== "object") return null;
          const value = (inboxEmail as Record<string, unknown>).ccProviderOnThread;
          return typeof value === "boolean" ? value : null;
        })();
        const routing = (prefs?.notificationRouting ?? {}) as {
          emailCc?: { allCustomerEmails?: boolean };
        };

        if (ccOverride === true) {
          const providerActor = await findTenantProviderActor(ctx.tenantId);
          if (providerActor?.email) {
            cc = [providerActor.email];
          }
        } else if (ccOverride === false) {
          cc = undefined;
        } else if (routing.emailCc?.allCustomerEmails && ctx.mode === "homeowner_dm") {
          const providerActor = await findTenantProviderActor(ctx.tenantId);
          if (providerActor?.email) {
            cc = [providerActor.email];
          }
        }
      }

      return { bodyHtml: html, bodyText: text, ccEmails: cc };
    });

    // ── 6b. Send reply via AgentMail ────────────────────────────────────────
    const sendResult = await step.run("send-reply", async () => {
      if (
        (ctx.mode === "homeowner_dm" || ctx.mode === "customer_group") &&
        !(await inboundReplyMaySend({
          tenantId: ctx.tenantId,
          messageType: "conversationalReplies",
          email: event.data.from,
        }))
      ) {
        return { status: "blocked" as const, messageId: "", error: "resolve_send_blocked" };
      }
      return agentmailAdapter.reply({
        inboxId: event.data.inboxId,
        messageId: event.data.agentmailMessageId,
        bodyText,
        bodyHtml,
        cc: ccEmails,
      });
    });

    // ── 7. Persist outbound message ───────────────────────────────────────────
    const outboundMsg = await step.run("persist-outbound", async () => {
      const msg = await prisma.message.create({
        data: {
          conversationId: ctx.conversationId,
          channel: "email",
          direction: "outbound",
          authorActorId: null,
          status: sendResult.status === "sent" ? "sent" : "failed",
          body: replyBody,
          bodyHtml,
          subject: `Re: ${event.data.subject}`,
          agentmailMessageId: sendResult.messageId || null,
          errorReason: sendResult.error ?? null,
          toolCalls: toolCalls as unknown as never,
        },
        select: { id: true },
      });

      // Record outbound transport cost
      await prisma.transportLedger.create({
        data: {
          tenantId: ctx.tenantId,
          messageId: msg.id,
          channel: "email",
          direction: "outbound",
          provider: "agentmail",
          costMicros: BigInt(0),
          externalId: sendResult.messageId || null,
        },
      });

      return msg;
    });

    // ── 8. Continuity spine (timestamps, task sync, commitments, memory) ─────
    await finalizeTurn({
      conversationId: ctx.conversationId,
      tenantId: ctx.tenantId,
      mode: ctx.mode,
      channel: "email",
      actorId: ctx.actorId,
      role: ctx.role,
      participants: ctx.participants,
      inboundBody: extractedText ?? "",
      replyBody,
      inboundMessageId: inboundMsg.id,
      outboundMessageId: outboundMsg.id,
      toolCalls,
      inboundMessageSid: `email:${inboundMsg.id}`,
      lastInboundAt: new Date(event.data.receivedAt),
      step,
    });

    return { ok: true, sentMessageId: sendResult.messageId };
  },
);
