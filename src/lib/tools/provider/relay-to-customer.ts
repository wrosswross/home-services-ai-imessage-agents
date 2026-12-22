import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { dispatchToCustomer } from "@/lib/delivery/dispatch-to-customer";
import { finishSideCustomerTask } from "@/lib/inbox/return-to-active-customer";
import { setPendingRelay, clearPendingRelay } from "@/lib/inbox/pending-relay";
import { syncRelayOutcomeToTask } from "@/lib/inbox/task-sync";
import {
  checkCustomerWriteScope,
  inFlightForWriteGuard,
} from "@/lib/inbox/customer-write-guard";
import { findInFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";
import {
  loadConversationCustomerFocus,
  refreshConversationFocusFromMessage,
  updateFocusFromActiveCustomer,
  updateFocusFromLookupCustomer,
} from "@/lib/inbox/conversation-customer-focus";
import { loadProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { extractStreetMention, resolveRelayCustomer } from "@/lib/inbox/resolve-relay-customer";
import { resolveOrCreateCustomerActor } from "@/lib/identity/resolve-or-create-actor";
import {
  localizeChannelName,
  localizeProviderCopy,
} from "@/lib/locale/localize-provider-copy";
import {
  loadCustomerPreferredLanguage,
  loadProviderPreferredLanguage,
} from "@/lib/locale/preferred-language";
import { translateOutboundMessage } from "@/lib/locale/translate-message";
import { getCustomerReachability } from "@/lib/memory/reachability";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";
import { createHash } from "node:crypto";

function formatCustomerName(firstName: string | null, lastName: string | null): string {
  return [firstName, lastName].filter(Boolean).join(" ") || "the customer";
}

/**
 * True when a relay target is the sender themselves. A provider who is also a
 * customer record on their own book resolves by phone to their own actor row, so
 * comparing actor ids is enough and costs no extra query.
 */
export function isSelfRelay(senderActorId: string, targetActorId: string): boolean {
  return senderActorId === targetActorId;
}

export const relayToCustomer = createTool({
  name: "relay_to_customer",
  description:
    "Send a message to a customer on the provider's behalf. Village will rephrase " +
    "the message in a professional, friendly tone in the customer's preferred language " +
    "and deliver via the best available channel (SMS when the customer has a phone number " +
    "on file with this provider and has not opted out, otherwise email). " +
    "Always pass the customer's actual name when possible. Do NOT pass bare pronouns " +
    "(her, him, them, ella, él, їй, йому) unless that person was just named in the same request. " +
    "Use this to ask a known customer which email should get a receipt or invoice when " +
    "contact on the draft is missing or does not match anyone on the book. " +
    "For time-sensitive messages (running late, on my way, schedule change), set " +
    "urgent=true to skip confirmation.",
  parameters: z.object({
    customerIdentifier: z.string().describe(
      "Customer's full name, phone number, email, street, unread-thread phrase, or conversationId. Prefer conversationId when list_unread_customer_threads returned one.",
    ),
    conversationId: z
      .string()
      .uuid()
      .optional()
      .describe("Customer conversation to send on. Use the conversationId from unread threads when the provider named a street or unread preview."),
    message: z.string().max(500).describe(
      "What to communicate to the customer. Village will rephrase this in its own voice in the customer's language. Do not include greetings or sign-offs.",
    ),
    urgent: z.boolean().optional().default(false).describe(
      "If true, send immediately without confirmation. Use for time-sensitive updates like 'running late' or 'on my way'.",
    ),
    channel: z
      .enum(["sms", "email"])
      .optional()
      .describe(
        "Pass only when the provider asked for a specific channel ('email that to her'). " +
          "Omit to use the thread's channel, which is the usual case.",
      ),
  }),
  handler: async (
    { customerIdentifier, message, urgent, conversationId, channel: requestedChannel },
    _opts,
  ): Promise<string> => {
    const ctx = requireCtx();

    const providerLanguage = await loadProviderPreferredLanguage(
      ctx.tenantId,
      ctx.conversationId,
    );

    if (!customerIdentifier || typeof customerIdentifier !== "string") {
      return localizeProviderCopy("relay_which_customer", providerLanguage);
    }
    if (!message || typeof message !== "string") {
      return providerLanguage === "es"
        ? "¿Qué les digo?"
        : providerLanguage === "uk"
          ? "Що їм передати?"
          : "What should I tell them?";
    }

    await refreshConversationFocusFromMessage(
      ctx.conversationId,
      ctx.tenantId,
      customerIdentifier,
    );

    const [activeCustomer, focus] = await Promise.all([
      loadProviderActiveCustomerContext(ctx.conversationId, ctx.tenantId),
      loadConversationCustomerFocus(ctx.conversationId, ctx.tenantId),
    ]);

    const resolution = await resolveRelayCustomer({
      tenantId: ctx.tenantId,
      customerIdentifier: conversationId ?? customerIdentifier,
      active: activeCustomer,
      focus,
      providerLanguage,
    });

    if (resolution.kind === "needs_clarification") {
      return resolution.message;
    }

    if (resolution.kind === "not_found") {
      if (activeCustomer) {
        return (
          `No customer found matching "${customerIdentifier}". ` +
          `Recent Needs You thread: ${activeCustomer.contactDisplayName}. ` +
          "Say their full name to switch customers."
        );
      }
      // A customer with no name on file cannot be found by name, but their group
      // is right there. Offer it instead of a dead end.
      const openGroup = await findInFlightCustomerGroup(ctx.tenantId);
      if (openGroup) {
        return (
          `No customer on the book matches "${customerIdentifier}". ` +
          `There is an open group thread with ${openGroup.customerDisplayName} ` +
          `(conversationId ${openGroup.conversationId}). ` +
          "If that is who you mean, say so or pass that conversationId, and I will send there. " +
          "You can also just say it in that thread yourself."
        );
      }
      return `No customer found matching "${customerIdentifier}".`;
    }

    if (resolution.kind === "lookup_ambiguous") {
      const list = resolution.customers
        .map((r, i) => {
          const name = formatCustomerName(r.firstName, r.lastName);
          return `${i + 1}. ${name}`;
        })
        .join("\n");
      return `Found ${resolution.customers.length} matches, which one?\n${list}`;
    }

    let customerActorId: string;
    let firstName: string;
    let completedDisplayName: string;
    let channelPreference: "sms" | "email" | undefined;
    let referencedConversationId: string | null = null;

    if (resolution.kind === "active") {
      customerActorId = resolution.active.customerActorId;
      completedDisplayName = resolution.active.contactDisplayName;
      firstName = completedDisplayName.split(/\s+/)[0] ?? "the customer";
      referencedConversationId = resolution.active.referencedConversationId;
      if (resolution.active.channel === "email") {
        channelPreference = "email";
      }
      await updateFocusFromActiveCustomer(
        ctx.conversationId,
        customerActorId,
        resolution.active.contactDisplayName,
      );
    } else if (resolution.kind === "focus") {
      customerActorId = resolution.focus.customerActorId;
      completedDisplayName = resolution.focus.contactDisplayName;
      firstName = completedDisplayName.split(/\s+/)[0] ?? "the customer";
      if (resolution.focus.preferredChannel === "email") {
        channelPreference = "email";
      }
    } else {
      const customer = resolution.customer;
      firstName = customer.firstName ?? "the customer";
      completedDisplayName =
        [customer.firstName, customer.lastName].filter(Boolean).join(" ") || firstName;

      // Known contacts sourced from CRM (public.customers) or a bare comms
      // actor never get a `userId` (no Village account), but they DO have a
      // phone/email on file - resolve (or mint) their Actor from that instead
      // of requiring an app account to exist first.
      const customerActor = await resolveOrCreateCustomerActor({
        userId: customer.userId,
        phone: customer.phone,
        email: customer.email,
        firstName: customer.firstName,
        lastName: customer.lastName,
      });

      if (!customerActor) {
        return (
          `${firstName} doesn't have a phone or email on file, so I have no way to reach them. ` +
          "Add their phone or email so I can message them, or share your Village contact link directly."
        );
      }

      customerActorId = customerActor.id;
      referencedConversationId = resolution.referencedConversationId ?? referencedConversationId;
      await updateFocusFromLookupCustomer(ctx.conversationId, ctx.tenantId, customer);
    }

    // A relay has to leave the building. Once, a customer's name resolved to
    // the provider's own CRM record and Village texted him his own message.
    if (isSelfRelay(ctx.actorId, customerActorId)) {
      return (
        `"${customerIdentifier}" resolves to you, not to a customer, so I did not send that. ` +
        "Tell me the customer's name, or the conversationId of the thread to send on."
      );
    }

    const topicBlock = await relayTopicMismatch({
      tenantId: ctx.tenantId,
      message,
      identifier: customerIdentifier,
      displayName: completedDisplayName,
      addressLine1: resolution.kind === "lookup" ? resolution.customer.addressLine1 : null,
      referencedConversationId,
    });
    if (topicBlock) return topicBlock;

    const inFlight = await findInFlightCustomerGroup(ctx.tenantId);
    const writeScope = checkCustomerWriteScope({
      providerMessage: message,
      targetDisplayName: completedDisplayName,
      inFlight: inFlightForWriteGuard(inFlight),
    });
    if (!writeScope.allowed) return writeScope.question;

    const reach = await getCustomerReachability(ctx.tenantId, customerActorId);

    if (reach.channels.length === 0) {
      // Distinguish an opt-out (we have a number but must not use it) from
      // genuinely having no way to reach the customer.
      if (reach.smsBlockedReason === "suppressed" && !reach.canEmail) {
        return (
          `${firstName} has opted out of text messages, so I can't reach them by SMS. ` +
          "Add their email so I can message them that way, or contact them directly."
        );
      }
      return (
        `${firstName} doesn't have a phone number or email on file, so I have no way to reach them. ` +
        "Add their phone or email so I can message them, or share your Village contact link directly."
      );
    }

    // An explicit "email that to her" outranks the thread's channel. If that
    // channel is unreachable, say so rather than quietly sending on the other
    // one: silent fallback is how a requested email went out as a text.
    if (requestedChannel && !reach.channels.includes(requestedChannel)) {
      return requestedChannel === "email"
        ? `I don't have an email address for ${firstName}, so I can't send it that way. ` +
            "I can text them instead, or add their email and I'll send it there."
        : `I can't text ${firstName} (no usable number, or they've opted out of texts). ` +
            "I can email them instead.";
    }

    const channel =
      requestedChannel ??
      (channelPreference && reach.channels.includes(channelPreference)
        ? channelPreference
        : reach.channels[0]!);

    const customerLanguage = await loadCustomerPreferredLanguage(
      ctx.tenantId,
      customerActorId,
      referencedConversationId ?? activeCustomer?.referencedConversationId,
    );

    const customerBody = await translateOutboundMessage({
      text: message,
      targetLanguage: customerLanguage,
      ctx,
      purpose: "customer_relay",
    });

    if (!urgent) {
      const preview = localizeProviderCopy("relay_send_preview", providerLanguage, {
        name: firstName,
        channel: localizeChannelName(channel, providerLanguage),
        message: customerBody,
      });
      const confirm = localizeProviderCopy("relay_send_confirm", providerLanguage);

      await setPendingRelay(ctx.conversationId, {
        customerActorId,
        customerDisplayName: completedDisplayName,
        customerFirstName: firstName,
        body: customerBody,
        channel,
        referencedConversationId:
          referencedConversationId ?? activeCustomer?.referencedConversationId ?? null,
        createdAt: new Date().toISOString(),
      });

      const threadNote =
        channel === "sms"
          ? "\n(Sends as a 1:1 SMS, not your Village quote/invoice group chat. Open in Messages opens the group.)"
          : "";
      return `${preview}\n${confirm}${threadNote}`;
    }

    await prisma.conversationEvent.create({
      data: {
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        customerActorId,
        kind: "provider_relay",
        summary: `Provider relayed to ${firstName}: "${customerBody}"`,
        metadata: { channel, urgent: true, customerLanguage },
      },
    });

    logger.info("relay_to_customer.queued", {
      tenantId: ctx.tenantId,
      customerActorId,
      channel,
      urgent,
      customerLanguage,
    });

    const dispatch = await dispatchToCustomer({
      tenantId: ctx.tenantId,
      customerActorId,
      body: customerBody,
      channelPreference: channel,
      idempotencyKey: `relay:${ctx.tenantId}:${customerActorId}:${createHash("sha256").update(customerBody).digest("hex").slice(0, 16)}`,
      messageType: "customerRelay",
      // The owner's words, relayed: an owner reply on the lead.
      leadActor: "owner",
    });

    if (!dispatch.ok) {
      return formatToolFailed(
        `Could not reach ${firstName} (${dispatch.reason}). Nothing was sent.`,
      );
    }

    await clearPendingRelay(ctx.conversationId);

    await syncRelayOutcomeToTask({
      tenantId: ctx.tenantId,
      providerConversationId: ctx.conversationId,
      referencedConversationId:
        referencedConversationId ?? activeCustomer?.referencedConversationId ?? null,
      customerActorId,
      providerMessage: message,
      outcome: `Sent to ${firstName} via ${dispatch.channel}: "${customerBody}"`,
      metadata: { relaySent: true, channel: dispatch.channel, urgent },
    });

    const returnHint = await finishSideCustomerTask(
      ctx.conversationId,
      ctx.tenantId,
      customerActorId,
      completedDisplayName,
    );

    const threadNote =
      dispatch.channel === "sms"
        ? " (shared Village group room when available)"
        : "";
    const sentLine = `Message accepted for delivery to ${firstName} via ${dispatch.channel}${threadNote}. Carrier delivery is confirmed separately.`;
    return formatToolOk(returnHint ? `${sentLine}\n${returnHint}` : sentLine);
  },
});

async function relayTopicMismatch(input: {
  tenantId: string;
  message: string;
  identifier: string;
  displayName: string;
  addressLine1: string | null;
  referencedConversationId: string | null;
}): Promise<string | null> {
  const street = extractStreetMention(`${input.identifier} ${input.message}`);
  const address = (input.addressLine1 ?? "").toLowerCase();
  if (street && address && !address.includes(street.split(/\s+/)[1]?.toLowerCase() ?? "\0")) {
    return (
      `Confirm the customer and address before I send. I matched ${input.displayName}` +
      `${input.addressLine1 ? ` at ${input.addressLine1}` : ""}. ` +
      `The note mentions ${street}. Reply with their full name and street to send.`
    );
  }

  if (!input.referencedConversationId) return null;
  const last = await prisma.message.findFirst({
    where: { conversationId: input.referencedConversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    select: { body: true, bodyText: true },
  });
  const preview = (last?.bodyText ?? last?.body ?? "").toLowerCase();
  const blob = `${input.message} ${input.identifier}`.toLowerCase();
  const leadTopic = /\bfence\b/.test(blob) ? "fence" : /\bdeck\b/.test(blob) ? "deck" : null;
  const threadTopic = /\bfence\b/.test(preview) ? "fence" : /\bdeck\b/.test(preview) ? "deck" : null;
  if (leadTopic && threadTopic && leadTopic !== threadTopic) {
    return (
      `That thread looks like a ${threadTopic} job, not ${leadTopic}. ` +
      `Confirm the customer name and street before I send.`
    );
  }
  return null;
}
