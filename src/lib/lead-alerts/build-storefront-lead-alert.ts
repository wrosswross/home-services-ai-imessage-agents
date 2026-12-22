// Assembles the owner's new-lead text for a storefront / instant quote lead:
// structured fields when the village app sent them, today's body parsing when
// it did not (older deploys, /api/leads/intake), the owner's alert prefs, and
// a short map link when the card shows one.
//
// composeLeadAlertText is pure; buildStorefrontLeadAlert adds the two reads
// (prefs, map link) and is what the storefront-lead-alert function calls.

import { formatPhoneDisplay } from "@/lib/inbox/format-display-name";
import {
  DEFAULT_LEAD_ALERT_PREFS,
  type LeadAlertPrefs,
} from "@/lib/lead-alerts/lead-alert-prefs";
import { formatEstimateCents, type LeadDetails } from "@/lib/lead-alerts/lead-details";
import { loadLeadAlertPrefs } from "@/lib/lead-alerts/load-lead-alert-prefs";
import { getOrCreateMapLink } from "@/lib/lead-alerts/map-link";
import { mapQueryForAddress, renderLeadAlert } from "@/lib/lead-alerts/render-lead-alert";
import type { SupportedLanguage } from "@/lib/locale/types";

export type LeadAlertFields = {
  customerName: string;
  customerPhoneE164: string;
  customerEmail: string | null;
  /** Structured fields from the village app; null on old payloads. */
  details: LeadDetails | null;
  /** parseStorefrontLeadNotifyFields(body), the fallback for old payloads. */
  parsedBody: { service: string; note: string };
  instantQuote?: { estimate: string; services?: string[] } | null;
  /** The customer text-back with the estimate was queued. */
  customerReplyQueued: boolean;
  /** What the customer answered to "can text me"; undefined when not asked. */
  consentSms?: boolean;
  /** A lead ad lead Vinny didn't text, by the texting-box setting: the owner calls. */
  textingHeld?: "not_ticked" | "no_box" | "box_unknown";
  /** The lead's sheet in Village; a held lead's text links it when contact details are hidden. */
  leadUrl?: string | null;
  photoCount: number;
};

const GENERIC_SERVICE = /^(general inquiry|a service)$/i;
const QUIZ_SUMMARY = /^instant quote:/i;

/** Service headline: structured, else the parsed body, else the quiz's short names. */
export function resolveAlertService(fields: LeadAlertFields): string | null {
  if (fields.details?.service) return fields.details.service;
  if (!GENERIC_SERVICE.test(fields.parsedBody.service.trim())) {
    return fields.parsedBody.service.trim() || null;
  }
  const services = fields.instantQuote?.services ?? [];
  return services.length > 0 ? services.join(", ") : null;
}

/** Customer note: their own words; never the quiz summary the card already shows. */
export function resolveAlertNote(fields: LeadAlertFields): string | null {
  if (fields.details) return fields.details.message ?? null;
  const note = fields.parsedBody.note.trim();
  if (!note || (fields.instantQuote && QUIZ_SUMMARY.test(note))) return null;
  return note;
}

/** What to search in Maps, only when the owner's card will show the link. */
export function leadAlertMapQuery(details: LeadDetails | null, prefs: LeadAlertPrefs): string | null {
  if (prefs.format !== "full" || !prefs.mapLink) return null;
  return mapQueryForAddress(details?.address);
}

/** The owner's text for these fields and prefs. Pure. */
export function composeLeadAlertText(
  fields: LeadAlertFields,
  opts: {
    language: SupportedLanguage;
    prefs?: LeadAlertPrefs;
    mapUrl?: string | null;
    footer?: string;
  },
): string {
  const details = fields.details;
  const estimate =
    fields.instantQuote?.estimate.trim() ||
    (details?.estimate ? formatEstimateCents(details.estimate) : null);

  return renderLeadAlert({
    language: opts.language,
    prefs: opts.prefs ?? DEFAULT_LEAD_ALERT_PREFS,
    customerName: fields.customerName,
    phoneDisplay: formatPhoneDisplay(fields.customerPhoneE164),
    email: fields.customerEmail,
    service: resolveAlertService(fields),
    address: details?.address ?? null,
    source: details?.source ?? null,
    estimate,
    estimateTexted: fields.customerReplyQueued,
    customerConsented: fields.consentSms,
    // Only when nothing went to the customer; a queued text-back wins.
    textingHeld: fields.customerReplyQueued ? null : (fields.textingHeld ?? null),
    leadUrl: fields.leadUrl ?? null,
    timing: details?.timing ?? null,
    preferredTime: details?.preferredTime?.label ?? null,
    note: resolveAlertNote(fields),
    photoCount: fields.photoCount,
    // A link only ever points at this lead's address.
    mapUrl: mapQueryForAddress(details?.address) ? (opts.mapUrl ?? null) : null,
    footer: opts.footer,
  });
}

/** Load the tenant's prefs, mint a map link if the card shows one, and compose. */
export async function buildStorefrontLeadAlert(
  fields: LeadAlertFields,
  opts: { tenantId: string; language: SupportedLanguage; footer?: string },
): Promise<string> {
  const prefs = await loadLeadAlertPrefs(opts.tenantId);
  const mapQuery = leadAlertMapQuery(fields.details, prefs);
  const mapUrl = mapQuery ? await getOrCreateMapLink(opts.tenantId, mapQuery) : null;
  return composeLeadAlertText(fields, {
    language: opts.language,
    prefs,
    mapUrl,
    footer: opts.footer,
  });
}
