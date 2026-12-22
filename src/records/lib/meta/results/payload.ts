/**
 * The Conversions API for CRM request. Pure, so the exact shape is
 * tested. Data minimization (the founder approved the privacy wording that commits
 * to this): each event carries Meta's own lead id and nothing about the
 * person. No name, email, phone, address, form answer or hashed PII.
 *
 * Docs read Nov 29, 2026 (Graph v27.0):
 * - Conversion Leads payload: event_name is a free-form stage label;
 *   event_time is Unix seconds, "up to 7 days before the event is sent" and
 *   "later than the lead generation time"; action_source must be
 *   "system_generated"; custom_data.event_source must be "crm";
 *   custom_data.lead_event_source names the CRM; user_data.lead_id is the
 *   15 to 17 digit leadgen_id from the webhook.
 *   https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration/payload-specification
 * - Platforms send "a unique partner_agent string together with the payload".
 *   https://developers.facebook.com/documentation/ads-commerce/conversions-api/guides/conversions-api-crm-for-platforms
 *   The Business SDK puts partner_agent on the request, not the event
 *   (facebook-nodejs-business-sdk EventRequest), so it goes at the top level.
 * - value and currency (ISO 4217) are "required for purchase events".
 *   https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/custom-data
 * - Up to 1,000 events per request; the same event_id and event_name sent
 *   twice is kept once; test_event_code only while testing.
 *   https://developers.facebook.com/documentation/ads-commerce/conversions-api/using-the-api
 *
 * lead_id goes as a string. Meta's sample shows a bare number, but a 17-digit
 * id doesn't fit a JavaScript number, and the Business SDK sends a string.
 */

export const META_CRM_EVENT_NAMES = ["Lead", "Schedule", "Purchase"] as const;
export type MetaCrmEventName = (typeof META_CRM_EVENT_NAMES)[number];

/** custom_data.lead_event_source: the CRM's name, as Meta's examples use it. */
export const LEAD_EVENT_SOURCE = "Village";
/** Top-level partner_agent. Change only with Meta's agreement (their guide asks to settle it with a Meta rep). */
export const PARTNER_AGENT = "village";
/** Meta takes up to 1,000; smaller batches lose less when one event is refused. */
export const MAX_EVENTS_PER_REQUEST = 250;

export type MetaCrmEvent = {
  leadgenId: string;
  eventName: MetaCrmEventName;
  eventTime: Date;
  /** Purchase only. */
  valueCents?: number | null;
  currency?: string | null;
};

/** Meta's lead ids are digits only, 15 to 17 of them; anything else Meta rejects. */
export function isMetaLeadId(value: string): boolean {
  return /^\d{15,17}$/.test(value);
}

/** The same id every time for a lead's stage, so a resend is counted once by Meta. */
export function crmEventId(leadgenId: string, eventName: MetaCrmEventName): string {
  return `village.${leadgenId}.${eventName.toLowerCase()}`;
}

/** Integer cents to Meta's decimal value (2500 -> 25, 1999 -> 19.99). */
export function centsToValue(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

/** ISO 4217 code, or USD: nothing free-form rides along in currency. */
const currencyCode = (raw: string | null | undefined): string => {
  const code = (raw ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "USD";
};

/**
 * One server event, exactly as sent. Every field is picked by name, so
 * nothing else a caller hands in (a name, phone, email, answers) can reach
 * Meta. A lead id that isn't Meta's digits throws rather than going out.
 */
export function buildCrmEvent(event: MetaCrmEvent) {
  if (!isMetaLeadId(event.leadgenId)) throw new Error("not a Meta lead id");
  if (!META_CRM_EVENT_NAMES.includes(event.eventName)) throw new Error("unknown event name");
  const customData: Record<string, string | number> = {
    event_source: "crm",
    lead_event_source: LEAD_EVENT_SOURCE,
  };
  if (
    event.eventName === "Purchase" &&
    typeof event.valueCents === "number" &&
    Number.isInteger(event.valueCents) &&
    event.valueCents > 0
  ) {
    customData.value = centsToValue(event.valueCents);
    customData.currency = currencyCode(event.currency);
  }
  return {
    event_name: event.eventName,
    event_time: Math.floor(event.eventTime.getTime() / 1000),
    event_id: crmEventId(event.leadgenId, event.eventName),
    action_source: "system_generated" as const,
    user_data: { lead_id: event.leadgenId },
    custom_data: customData,
  };
}

/**
 * The form fields of POST /{dataset_id}/events (the access token is added by
 * the sender). `data` is the JSON array Meta's curl examples send as a field.
 */
export function buildCrmRequestParams(
  events: MetaCrmEvent[],
  opts: { testEventCode?: string | null } = {},
): Record<string, string> {
  const params: Record<string, string> = {
    data: JSON.stringify(events.map(buildCrmEvent)),
    partner_agent: PARTNER_AGENT,
  };
  const code = opts.testEventCode?.trim();
  if (code) params.test_event_code = code;
  return params;
}
