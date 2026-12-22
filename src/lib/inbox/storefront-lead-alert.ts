// The owner's "new lead" text for a storefront / quote form submit. Every new
// lead gets one, returning customers included, and at most one per lead.
// Queued by receiveStorefrontLead and sent by the storefront-lead-alert
// Inngest function, which also waits out a provider whose account is still
// being provisioned.

import { notifyProvider } from "@/lib/delivery/notify-provider";
import { customerFirstName, freeReplyFooter } from "@/lib/instant-quote/free-reply-footer";
import {
  buildStorefrontLeadAlert,
  composeLeadAlertText,
  type LeadAlertFields,
} from "@/lib/lead-alerts/build-storefront-lead-alert";
import type { LeadAlertPrefs } from "@/lib/lead-alerts/lead-alert-prefs";
import type { LeadDetails } from "@/lib/lead-alerts/lead-details";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import type { SupportedLanguage } from "@/lib/locale/types";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { villageLeadUrl } from "@/lib/village/lead-url";

export const STOREFRONT_LEAD_ALERT_EVENT = "comms/storefront-lead.owner-alert";

export type StorefrontLeadAlertInput = {
  tenantId: string;
  /** public.leads.id; null for an old caller that sends none. */
  leadId: string | null;
  conversationId: string;
  customerActorId: string;
  customerName: string;
  customerPhoneE164: string;
  customerEmail: string | null;
  service: string;
  note: string;
  requestedQuote: boolean;
  mediaImageUrls: string[];
  /** Task preview, carried into the provider thread's facts. */
  preview: string;
  /** Free plan standing for the footer line; null on Lite, Pro, beta, or no text-back. */
  freeReply: { used: number; cap: number; overCap: boolean } | null;
  idempotencyKey: string;
  // Optional so alerts queued before these fields existed still send.
  /** Structured service, estimate, address, and source from the village app. */
  leadDetails?: LeadDetails | null;
  instantQuote?: { estimate: string; services?: string[] } | null;
  /** The customer text-back with the estimate was queued. */
  customerReplyQueued?: boolean;
  consentSms?: boolean;
  /** A lead ad lead Vinny didn't text, by the texting-box setting. */
  textingHeld?: "not_ticked" | "no_box" | "box_unknown";
  /** public.provider_leads.id: a held lead's text links its sheet when contact details are hidden. */
  providerLeadId?: string;
};

export type StorefrontLeadAlertResult =
  | { ok: true; duplicate: boolean }
  | { ok: false; reason: string };

/** One owner alert per lead; falls back to the inbound message without a lead id. */
export function storefrontLeadAlertIdempotencyKey(opts: {
  leadId?: string | null;
  inboundMessageId: string;
}): string {
  return `storefront-lead-alert:${opts.leadId ?? opts.inboundMessageId}`;
}

function alertFields(input: StorefrontLeadAlertInput): LeadAlertFields {
  return {
    customerName: input.customerName,
    customerPhoneE164: input.customerPhoneE164,
    customerEmail: input.customerEmail,
    details: input.leadDetails ?? null,
    parsedBody: { service: input.service, note: input.note },
    instantQuote: input.instantQuote ?? null,
    customerReplyQueued: input.customerReplyQueued === true,
    consentSms: input.consentSms,
    textingHeld: input.textingHeld,
    leadUrl: input.providerLeadId ? villageLeadUrl(input.providerLeadId) : null,
    photoCount: input.mediaImageUrls.length,
  };
}

function alertFooter(input: StorefrontLeadAlertInput, language: SupportedLanguage): string | undefined {
  if (!input.freeReply) return undefined;
  return (
    freeReplyFooter({
      ...input.freeReply,
      customerFirstName: customerFirstName(input.customerName),
      language,
    }) ?? undefined
  );
}

/**
 * The owner's text (full card or one line, per their lead alert prefs), then
 * the Free plan line when there is one. Pure: pass prefs and the map link.
 */
export function composeStorefrontLeadAlert(
  input: StorefrontLeadAlertInput,
  language: SupportedLanguage,
  view: { prefs?: LeadAlertPrefs; mapUrl?: string | null } = {},
): string {
  return composeLeadAlertText(alertFields(input), {
    language,
    prefs: view.prefs,
    mapUrl: view.mapUrl,
    footer: alertFooter(input, language),
  });
}

async function alreadySent(input: StorefrontLeadAlertInput): Promise<boolean> {
  if (!input.leadId) return false;
  const receipt = await prisma.storefrontLeadReceipt.findUnique({
    where: { tenantId_leadId: { tenantId: input.tenantId, leadId: input.leadId } },
    select: { ownerAlertSentAt: true },
  });
  return Boolean(receipt?.ownerAlertSentAt);
}

/** Text the owner about this lead unless it already went out. */
export async function sendStorefrontLeadAlert(
  input: StorefrontLeadAlertInput,
): Promise<StorefrontLeadAlertResult> {
  if (await alreadySent(input)) return { ok: true, duplicate: true };

  const language = await loadProviderPreferredLanguage(input.tenantId);
  const result = await notifyProvider({
    tenantId: input.tenantId,
    message: await buildStorefrontLeadAlert(alertFields(input), {
      tenantId: input.tenantId,
      language,
      footer: alertFooter(input, language),
    }),
    mediaImageUrls: input.mediaImageUrls,
    sourceConversationId: input.conversationId,
    pendingFacts: {
      referencedConversationId: input.conversationId,
      customerActorId: input.customerActorId,
      active_customer_name: input.customerName,
      active_customer_summary: input.preview,
      conversation_focus_customer_actor_id: input.customerActorId,
      conversation_focus_customer_name: input.customerName,
    },
  });
  if (!result.ok) return result;

  if (input.leadId) {
    // The text is out. A failed marker must not throw, or the step retry
    // would text the owner again; the event id still dedupes for 24 hours.
    try {
      await prisma.storefrontLeadReceipt.updateMany({
        where: { tenantId: input.tenantId, leadId: input.leadId },
        data: { ownerAlertSentAt: new Date(), ownerAlertFailedReason: null },
      });
    } catch (err) {
      logger.error("storefront_lead.owner_alert_mark_failed", {
        tenantId: input.tenantId,
        leadId: input.leadId,
        err: String(err),
      });
    }
  }
  return { ok: true, duplicate: false };
}

/** Out of retries: log loudly and mark the receipt so the miss is findable. */
export async function recordStorefrontLeadAlertGaveUp(
  input: StorefrontLeadAlertInput,
  reason: string,
): Promise<void> {
  logger.error("storefront_lead.owner_alert_gave_up", {
    tenantId: input.tenantId,
    leadId: input.leadId,
    conversationId: input.conversationId,
    reason,
  });
  if (!input.leadId) return;
  await prisma.storefrontLeadReceipt.updateMany({
    where: { tenantId: input.tenantId, leadId: input.leadId, ownerAlertSentAt: null },
    data: { ownerAlertGaveUpAt: new Date(), ownerAlertFailedReason: reason.slice(0, 500) },
  });
}
