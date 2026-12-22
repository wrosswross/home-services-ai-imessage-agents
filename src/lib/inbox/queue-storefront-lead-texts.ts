// Queues the two texts a storefront lead produces. Both go through Inngest
// with an event id keyed by the lead, so a retried submit never queues a
// second copy. The instant quote text-back holds a Free plan slot first.

import type { RecordedLead } from "@/lib/inbox/record-storefront-lead";
import type { StorefrontLeadAlertInput } from "@/lib/inbox/storefront-lead-alert";
import { inngest } from "@/lib/inngest";
import {
  freeReplyLeadKey,
  releaseFreeAgentReply,
  reserveFreeAgentReply,
  type FreeReplyDecision,
} from "@/lib/instant-quote/free-reply-cap";
import {
  INSTANT_QUOTE_REPLY_EVENT,
  instantQuoteIdempotencyKey,
  type InstantQuoteReplyInput,
} from "@/lib/instant-quote/send-reply";
import { logger } from "@/lib/logger";

/**
 * What happened to the customer text-back: not_applicable (nothing to send
 * or no consent), unlimited (Lite, Pro, beta), counted (Free, within the
 * month's replies), over_cap (Free, month full, nothing sent).
 */
export type FreeReplyOutcome = FreeReplyDecision["kind"] | "not_applicable";

export type CustomerReplyRequest = {
  tenantId: string;
  leadId?: string;
  customerName: string;
  phoneE164: string;
  instantQuote?: {
    estimate: string;
    services?: string[];
    unpricedServices?: string[];
  };
  /** No estimate to send: text "we got your request" instead. */
  requestReceived?: { services?: string[] };
  /** "walkthrough": offer to set up a walkthrough instead of a price by text. */
  unpricedPricing?: "text" | "walkthrough";
  consentSms?: boolean;
  /** Street address from the form, for a reply that has no price. */
  addressLine1?: string | null;
};

/** Send one event; false (logged) when Inngest did not take it. */
export async function queueStorefrontLeadEvent(
  name: string,
  id: string,
  data: InstantQuoteReplyInput | StorefrontLeadAlertInput,
  log: Record<string, unknown>,
): Promise<boolean> {
  try {
    // Inngest drops a second event with the same id, so a retried submit
    // cannot queue a second text.
    await inngest.send({ name, id, data });
    return true;
  } catch (err) {
    logger.error("storefront_lead.queue_failed", {
      event: name,
      ...log,
      err: String(err),
    });
    return false;
  }
}

export type CustomerReply = {
  queued: boolean;
  /** False only when queueing failed, so the caller should retry. */
  ok: boolean;
  outcome: FreeReplyOutcome;
  footer: StorefrontLeadAlertInput["freeReply"];
};

/**
 * Decide on and queue the customer text-back (the estimate, or "we got your
 * request" when there is none), holding a Free slot first.
 */
export async function queueCustomerReply(
  input: CustomerReplyRequest,
  lead: RecordedLead,
): Promise<CustomerReply> {
  const estimate = input.instantQuote?.estimate.trim() || null;
  if ((!estimate && !input.requestReceived) || input.consentSms !== true) {
    return { queued: false, ok: true, outcome: "not_applicable", footer: null };
  }

  const leadKey = freeReplyLeadKey({
    leadId: input.leadId,
    inboundMessageId: lead.inboundMessageId,
  });
  const decision = await reserveFreeAgentReply({
    tenantId: input.tenantId,
    leadKey,
  });
  if (decision.kind === "over_cap") {
    logger.info("storefront_lead.free_reply_over_cap", {
      tenantId: input.tenantId,
      leadId: input.leadId ?? null,
      used: decision.used,
    });
    return {
      queued: false,
      ok: true,
      outcome: "over_cap",
      footer: { used: decision.used, cap: decision.cap, overCap: true },
    };
  }

  const services = estimate
    ? input.instantQuote?.services
    : input.requestReceived?.services;
  const unpricedServices = estimate
    ? input.instantQuote?.unpricedServices
    : undefined;
  const idempotencyKey = instantQuoteIdempotencyKey({
    leadId: input.leadId,
    inboundMessageId: lead.inboundMessageId,
  });
  const data: InstantQuoteReplyInput = {
    tenantId: input.tenantId,
    conversationId: lead.conversationId,
    customerActorId: lead.customerActorId,
    customerName: input.customerName,
    customerPhoneE164: input.phoneE164,
    ...(estimate ? { estimate } : {}),
    ...(services?.length ? { services } : {}),
    ...(unpricedServices?.length ? { unpricedServices } : {}),
    ...(input.unpricedPricing === "walkthrough" ? { walkthrough: true } : {}),
    ...(input.addressLine1?.trim() ? { addressLine1: input.addressLine1.trim() } : {}),
    leadId: input.leadId ?? null,
    idempotencyKey,
    ...(decision.kind === "counted"
      ? { freeReplyLeadKey: decision.leadKey }
      : {}),
  };
  const queued = await queueStorefrontLeadEvent(
    INSTANT_QUOTE_REPLY_EVENT,
    idempotencyKey,
    data,
    {
      tenantId: input.tenantId,
      leadId: input.leadId ?? null,
    },
  );

  if (!queued && decision.kind === "counted" && !lead.duplicate) {
    // Nothing will send, so the slot goes back; the caller's retry takes it
    // again. On a retry the first attempt's reply may be in flight, so keep it.
    await releaseFreeAgentReply({
      tenantId: input.tenantId,
      leadKey: decision.leadKey,
    }).catch((err: unknown) =>
      logger.error("storefront_lead.free_reply_release_failed", {
        tenantId: input.tenantId,
        leadKey: decision.leadKey,
        err: String(err),
      }),
    );
  }

  return {
    queued,
    ok: queued,
    outcome: decision.kind,
    footer:
      decision.kind === "counted"
        ? { used: decision.used, cap: decision.cap, overCap: false }
        : null,
  };
}
