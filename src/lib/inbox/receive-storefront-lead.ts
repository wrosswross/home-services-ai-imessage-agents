// Turns a public storefront form submission (message form or quote quiz) into
// a real homeowner_dm conversation + Needs You task, and texts the owner, the
// same shape a genuine inbound text produces, without a real Blooio
// round-trip (the homeowner submitted a web form, not an SMS).
//
// Called from POST /api/inbox/storefront-lead, which the village app's
// /api/leads/intake and /api/forms/public/submit routes hit right after
// creating the Lead row. This runs inside that request, so it only does the
// quick database writes and hands both texts to Inngest:
// - the owner alert (storefront-lead-alert), for every new lead, returning
//   customers included, once per lead;
// - the customer text-back for an instant quote (instant-quote-reply), or a
//   "we got your request" text when there is no price to send, which the
//   Free plan gives to the first FREE_AGENT_REPLY_CAP leads a month.
// A retried POST for the same lead is safe: the receipt row, the Free slot,
// and both event ids are keyed by the lead.

import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import {
  queueCustomerReply,
  queueStorefrontLeadEvent,
  type FreeReplyOutcome,
} from "@/lib/inbox/queue-storefront-lead-texts";
import {
  normalizePhotoRefs,
  recordStorefrontLead,
  type RecordedLead,
  type StorefrontLeadPhotoRef,
} from "@/lib/inbox/record-storefront-lead";
import {
  STOREFRONT_LEAD_ALERT_EVENT,
  storefrontLeadAlertIdempotencyKey,
} from "@/lib/inbox/storefront-lead-alert";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import { isTestLeadPhone } from "@/lib/inbox/test-lead-phone";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import type { LeadDetails } from "@/lib/lead-alerts/lead-details";
import { logger } from "@/lib/logger";

export type ReceiveStorefrontLeadInput = {
  tenantId: string;
  customerName: string;
  customerPhone: string;
  body: string;
  /** public.leads.id. Keys retries, the owner alert and the Free reply slot. */
  leadId?: string;
  /** Optional, village intake may omit email; phone-only SMS is fine. */
  customerEmail?: string | null;
  photoUrls?: string[];
  photoRefs?: StorefrontLeadPhotoRef[];
  /**
   * Set when the lead came from a provider's instant quote (quote quiz). The
   * customer is texted back with this estimate and open times.
   */
  instantQuote?: {
    estimate: string;
    services?: string[];
    unpricedServices?: string[];
  };
  /** The customer checked "{business} can text me about this quote." */
  consentSms?: boolean;
  /**
   * Set when there is no estimate to send (the owner's own website form, or
   * price by text). The customer is texted that the request came in.
   */
  requestReceived?: { services?: string[] };
  /** "walkthrough": the owner prices unpriced services after a walkthrough. */
  unpricedPricing?: "text" | "walkthrough";
  /** Vinny held back the first text by the texting-box setting; the owner calls. */
  textingHeld?: "not_ticked" | "no_box" | "box_unknown";
  /** public.provider_leads.id, for a held lead's link to its sheet. */
  providerLeadId?: string;
  /** Structured service, estimate, address, and source. Null on old payloads. */
  leadDetails?: LeadDetails | null;
};

export type ReceiveStorefrontLeadResult =
  | {
      ok: true;
      /** True when this lead was already recorded (a retried POST). */
      duplicate: boolean;
      conversationId: string;
      /** Null only when the Needs You task could not be written. */
      taskId: string | null;
      /** The owner alert is with Inngest, which retries until it is sent. */
      ownerAlertQueued: true;
      /** True when the instant quote text-back to the customer was queued. */
      customerReplyQueued: boolean;
      freeReply: FreeReplyOutcome;
    }
  | {
      ok: false;
      reason: string;
      /** True when the caller should retry the same request. */
      retryable: boolean;
    };

/** Meta lines village appends to the lead body; not customer free-text. */
const LEAD_BODY_META_LINE =
  /^(Photos:\s*\d+\s+attached|Address:\s*|Requested slot:\s*)/i;

const SERVICE_HEADLINE_MAX = 80;

function looksLikeFreeformMessage(text: string): boolean {
  return /[.?!]/.test(text) || text.split(/\s+/).filter(Boolean).length >= 6;
}

/**
 * Split storefront lead body into service + customer note for the provider SMS.
 * Village quote forms send `service\nnotes`; message forms send a single blurb.
 * Address / slot / photos lines are stripped from the note (photos get their
 * own SMS line + media attachments).
 */
export function parseStorefrontLeadNotifyFields(body: string): {
  service: string;
  note: string;
  requestedQuote: boolean;
} {
  const contentLines = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !LEAD_BODY_META_LINE.test(line));

  if (contentLines.length === 0) {
    return { service: "a service", note: "", requestedQuote: false };
  }

  if (contentLines.length === 1) {
    const only = contentLines[0]!;
    // Message-form blurbs → "reached out" + Note line (avoid stuffing the
    // whole sentence into the headline). Short topic labels stay in the
    // headline as "reached out about {service}".
    if (looksLikeFreeformMessage(only) || only.length > SERVICE_HEADLINE_MAX) {
      return { service: "General inquiry", note: only, requestedQuote: false };
    }
    return { service: only, note: "", requestedQuote: false };
  }

  const service = contentLines[0]!;
  let note = contentLines.slice(1).join("\n").trim();
  // Strip a redundant leading service-name echo if the blurb repeats it.
  const servicePrefix = new RegExp(
    `^${service.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:\\-–—]?\\s*`,
    "i",
  );
  note = note.replace(servicePrefix, "").trim();

  return { service, note, requestedQuote: true };
}

/** Open or bump the Needs You task. A failure here must not stop the owner alert. */
async function upsertLeadTask(
  input: ReceiveStorefrontLeadInput,
  lead: RecordedLead,
  fields: {
    phoneE164: string;
    customerName: string;
    preview: string;
    requestedQuote: boolean;
    service: string;
    photoCount: number;
  },
): Promise<string | null> {
  const title = fields.requestedQuote
    ? `New quote request from ${fields.customerName}`
    : `New message from ${fields.customerName}`;
  await reopenInboxTask({
    tenantId: input.tenantId,
    kind: "callback_requested",
    title,
    preview: fields.preview,
    referencedConversationId: lead.conversationId,
    subjectActorId: lead.customerActorId,
    reason: "new_customer_decision",
  });
  // Written every time: createInboxTask replaces metadata on a repeat lead.
  const isTest = await isTestLeadPhone(input.tenantId, fields.phoneE164);
  const taskResult = await createInboxTask({
    tenantId: input.tenantId,
    kind: "callback_requested",
    title,
    preview: fields.preview,
    referencedConversationId: lead.conversationId,
    subjectActorId: lead.customerActorId,
    metadata: {
      trigger: "storefront_lead",
      isTest,
      customerName: fields.customerName,
      customerPhone: fields.phoneE164,
      customerEmail: input.customerEmail?.trim() || null,
      leadId: input.leadId ?? null,
      photoCount: fields.photoCount,
      serviceName: input.leadDetails?.service ?? fields.service,
      ...(input.leadDetails ? { leadDetails: input.leadDetails } : {}),
    },
  });
  if (!taskResult.ok) {
    logger.warn("storefront_lead.inbox_task_failed", {
      tenantId: input.tenantId,
      leadId: input.leadId ?? null,
      reason: taskResult.reason,
    });
    return null;
  }
  return taskResult.taskId;
}

/**
 * Record the lead, queue the customer text-back (instant quote, within the
 * plan's replies), open the Needs You task, and queue the owner alert.
 * ok:false with retryable means the owner alert or the customer text-back
 * is not safely queued, and the same request should be sent again.
 */
export async function receiveStorefrontLead(
  input: ReceiveStorefrontLeadInput,
): Promise<ReceiveStorefrontLeadResult> {
  const phoneE164 = tryNormalizePhone(input.customerPhone);
  if (!phoneE164) {
    return { ok: false, reason: "invalid_phone", retryable: false };
  }

  const customerName = input.customerName.trim() || "A homeowner";
  const body = input.body.trim();
  if (!body) {
    return { ok: false, reason: "empty_body", retryable: false };
  }
  const photoRefs = normalizePhotoRefs(input);
  const mediaImageUrls = photoRefs
    .map((ref) => ref.url)
    .filter((url): url is string => Boolean(url));
  const { service, note, requestedQuote } =
    parseStorefrontLeadNotifyFields(body);
  const preview = body.slice(0, 500);

  const lead = await recordStorefrontLead({
    tenantId: input.tenantId,
    leadId: input.leadId,
    phoneE164,
    customerName,
    body,
    photoRefs,
  });

  // Speed to lead: the customer's text-back is queued before the provider-side
  // bookkeeping. A repeat quote from the same customer is a new lead and gets
  // its own text.
  const reply = await queueCustomerReply(
    {
      tenantId: input.tenantId,
      leadId: input.leadId,
      customerName,
      phoneE164,
      instantQuote: input.instantQuote,
      requestReceived: input.requestReceived,
      unpricedPricing: input.unpricedPricing,
      consentSms: input.consentSms,
      addressLine1: input.leadDetails?.address?.line1 ?? null,
    },
    lead,
  );

  // The task exists before the alert runs, so the alert can link it to the
  // provider thread.
  const taskId = await upsertLeadTask(input, lead, {
    phoneE164,
    customerName,
    preview,
    requestedQuote,
    service,
    photoCount: photoRefs.length,
  });

  // Every new lead texts the owner, including a returning customer whose
  // task was reopened or is still open. Dedupe is per lead, not per task.
  const alertKey = storefrontLeadAlertIdempotencyKey({
    leadId: input.leadId,
    inboundMessageId: lead.inboundMessageId,
  });
  const alertQueued = await queueStorefrontLeadEvent(
    STOREFRONT_LEAD_ALERT_EVENT,
    alertKey,
    {
      tenantId: input.tenantId,
      leadId: input.leadId ?? null,
      conversationId: lead.conversationId,
      customerActorId: lead.customerActorId,
      customerName,
      customerPhoneE164: phoneE164,
      customerEmail: input.customerEmail?.trim() || null,
      service,
      note,
      requestedQuote,
      mediaImageUrls,
      preview,
      freeReply: reply.footer,
      idempotencyKey: alertKey,
      leadDetails: input.leadDetails ?? null,
      instantQuote: input.instantQuote ?? null,
      customerReplyQueued: reply.queued,
      ...(input.consentSms !== undefined
        ? { consentSms: input.consentSms }
        : {}),
      ...(input.textingHeld ? { textingHeld: input.textingHeld } : {}),
      ...(input.textingHeld && input.providerLeadId
        ? { providerLeadId: input.providerLeadId }
        : {}),
    },
    { tenantId: input.tenantId, leadId: input.leadId ?? null },
  );

  if (!alertQueued) {
    return { ok: false, reason: "owner_alert_queue_failed", retryable: true };
  }
  if (!reply.ok) {
    return {
      ok: false,
      reason: "customer_reply_queue_failed",
      retryable: true,
    };
  }

  return {
    ok: true,
    duplicate: lead.duplicate,
    conversationId: lead.conversationId,
    taskId,
    ownerAlertQueued: true,
    customerReplyQueued: reply.queued,
    freeReply: reply.outcome,
  };
}
