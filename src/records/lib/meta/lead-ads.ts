import { createHmac, timingSafeEqual } from "node:crypto";

import { customerPhone, postalCode } from "@/records/lib/customers/contact-fields";
import { META_GRAPH_VERSION } from "@/records/lib/meta/graph-version";
import { parseAttributionInput, type StorefrontAttribution } from "@/records/lib/storefront/attribution";

/**
 * Pure helpers for Meta lead ads (Instant Forms). The webhook route verifies
 * Meta's signature, pulls each new lead from the Graph API, and hands it to
 * Village's own Inbox as a lead, so a lead from a Village ad texts the owner
 * the same way a homeowner's form submission does.
 *
 * Nothing here touches the database or the network on its own; the Graph
 * fetch takes an injected `fetch` so tests stay offline.
 */

export { META_GRAPH_VERSION };

/** Every Graph call gives up after 5 seconds so the webhook answers Meta in time. */
const GRAPH_TIMEOUT_MS = 5000;

const LEAD_FIELDS = [
  "created_time",
  "field_data",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "campaign_id",
  "campaign_name",
  "form_id",
  "platform",
  "is_organic",
  // Optional custom disclaimer checkboxes (the texting box) are not in
  // field_data; Meta returns them only in this field (Retrieving Leads guide).
  "custom_disclaimer_responses",
].join(",");

/** One `leadgen` change from the webhook. Only `leadgenId` is required. */
export type LeadgenChange = {
  leadgenId: string;
  pageId: string | null;
  formId: string | null;
  adId: string | null;
};

/** The lead as the Graph API returns it, trimmed to what Village uses. */
export type MetaLead = {
  id: string;
  createdTime: string | null;
  fieldData: Array<{ name: string; values: string[] }>;
  /** Null for organic leads and for every test lead (Meta never ties those to an ad). */
  adId: string | null;
  adName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  formId: string | null;
  /** "fb" | "ig" | other platform codes Meta adds later. */
  platform: string | null;
  isOrganic: boolean;
  /** The form's custom disclaimer checkboxes as this person left them. */
  disclaimerResponses: Array<{ key: string; checked: boolean }>;
};

export type LeadContact = {
  name: string | null;
  phone: string | null;
  email: string | null;
  /** Every non-contact question, readable ("What's your trade?" -> "Pressure washing"). */
  answers: Array<{ question: string; answer: string }>;
  /** Meta's standard address questions, read by key (never guessed from custom questions). */
  address: { line1?: string; city?: string; state?: string; zip?: string } | null;
  /** Answers to a question that names a service ("What service do you need?"), readable. For the owner. */
  services: string[];
  /**
   * The subset of `services` safe to name in the customer's text: short
   * service names only (see `isCustomerSafeService`). Empty means the
   * composer's unknown-service line.
   */
  customerServices: string[];
  /** The answer to a "when" question ("When do you need it?"), if the form asks one. */
  timing: string | null;
  /** The customer's own words from a message or notes question, if the form asks one. */
  note: string | null;
  /**
   * True for leads from Meta's Lead Ads Testing Tool, whose fields read
   * "<test lead: dummy data for phone_number>". They have no real phone.
   */
  isTest: boolean;
};

/**
 * Meta signs the raw body with the app secret: `X-Hub-Signature-256: sha256=<hex>`.
 * Constant-time compare; any malformed header is a reject.
 */
export function verifyMetaSignature(
  rawBody: string,
  header: string | null,
  appSecret: string,
): boolean {
  if (!header || !appSecret) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const given = Buffer.from(match[1]!, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Subscription handshake: Meta sends GET ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…
 * Returns the challenge to echo back, or null to refuse.
 */
export function verifySubscription(
  params: URLSearchParams,
  verifyToken: string | undefined,
): string | null {
  if (!verifyToken) return null;
  if (params.get("hub.mode") !== "subscribe") return null;
  const given = params.get("hub.verify_token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(verifyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return params.get("hub.challenge");
}

function str(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** Pull every `leadgen` change out of a page webhook body. Ignores everything else. */
export function parseLeadgenWebhook(body: unknown): LeadgenChange[] {
  if (!body || typeof body !== "object") return [];
  const { object, entry } = body as { object?: unknown; entry?: unknown };
  if (object !== "page" || !Array.isArray(entry)) return [];

  const out: LeadgenChange[] = [];
  const seen = new Set<string>();
  for (const e of entry) {
    const entryObj = e as { id?: unknown; changes?: unknown } | null;
    const changes = entryObj?.changes;
    if (!Array.isArray(changes)) continue;
    // For a Page subscription the entry id is the Page id; value.page_id wins when present.
    const entryPageId = str(entryObj?.id);
    for (const change of changes) {
      const c = change as { field?: unknown; value?: Record<string, unknown> } | null;
      if (c?.field !== "leadgen" || !c.value) continue;
      const leadgenId = str(c.value.leadgen_id);
      if (!leadgenId || seen.has(leadgenId)) continue;
      seen.add(leadgenId);
      out.push({
        leadgenId,
        pageId: str(c.value.page_id) ?? entryPageId,
        formId: str(c.value.form_id),
        adId: str(c.value.ad_id),
      });
    }
  }
  return out;
}

export class MetaLeadFetchError extends Error {
  constructor(
    message: string,
    /** True when retrying later could work (network, 5xx, rate limit). */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "MetaLeadFetchError";
  }
}

/** GET /{leadgen_id} with a Page access token that has leads_retrieval. */
export async function fetchMetaLead(
  leadgenId: string,
  accessToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MetaLead> {
  const url =
    `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(leadgenId)}` +
    `?fields=${LEAD_FIELDS}&access_token=${encodeURIComponent(accessToken)}`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new MetaLeadFetchError(`network: ${String(err)}`.slice(0, 200), true);
  }

  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !data || data.error) {
    const status = response.status;
    const retryable = status >= 500 || status === 429;
    const code = (data?.error as { code?: unknown } | undefined)?.code;
    // Never echo the token: the message carries only status and Graph error code.
    throw new MetaLeadFetchError(
      `graph ${status}${code ? ` code ${String(code)}` : ""}`,
      retryable,
    );
  }

  const rawFields = Array.isArray(data.field_data) ? data.field_data : [];
  const fieldData = rawFields
    .map((f) => {
      const item = f as { name?: unknown; values?: unknown };
      const name = str(item.name);
      const values = Array.isArray(item.values)
        ? item.values.map(str).filter((v): v is string => v !== null)
        : [];
      return name ? { name, values } : null;
    })
    .filter((f): f is { name: string; values: string[] } => f !== null);

  return {
    id: str(data.id) ?? leadgenId,
    createdTime: str(data.created_time),
    fieldData,
    adId: str(data.ad_id),
    adName: str(data.ad_name),
    adsetId: str(data.adset_id),
    adsetName: str(data.adset_name),
    campaignId: str(data.campaign_id),
    campaignName: str(data.campaign_name),
    formId: str(data.form_id),
    platform: str(data.platform),
    isOrganic: data.is_organic === true,
    disclaimerResponses: readDisclaimerResponses(data.custom_disclaimer_responses),
  };
}

/** Meta sends is_checked as "1" (ticked) or "" (not), per its guide; booleans are taken too. */
export function readDisclaimerResponses(raw: unknown): MetaLead["disclaimerResponses"] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((row) => {
      const r = (row ?? {}) as { checkbox_key?: unknown; is_checked?: unknown };
      const key = str(r.checkbox_key);
      if (!key) return null;
      const v = r.is_checked;
      const checked = v === true || v === 1 || v === "1" || v === "true";
      return { key, checked };
    })
    .filter((r): r is { key: string; checked: boolean } => r !== null);
}

// A custom disclaimer checkbox that asks to text: "You can text me", "I agree
// to receive SMS", "Acepto mensajes de texto". Any other checkbox (terms,
// marketing email) is not the texting box.
const TEXTING_BOX_TEXT = /\b(text|texts|texting|texted|sms|textos?)\b|mensajes? de texto/i;

/** The key of the form's texting box among its disclaimer checkboxes, or null when it has none. */
export function textingBoxKeyFrom(
  checkboxes: ReadonlyArray<{ key: string | null; text: string | null }>,
): string | null {
  for (const box of checkboxes) {
    if (box.key && box.text && TEXTING_BOX_TEXT.test(box.text)) return box.key.slice(0, 100);
  }
  return null;
}

/**
 * Whether this person ticked the form's texting box: null when the form has
 * no texting box Village knows of, false when it has one and it was left
 * empty (Meta may leave an unticked box out of the responses).
 */
export function textingBoxTicked(
  textingBoxKey: string | null | undefined,
  responses: MetaLead["disclaimerResponses"],
): boolean | null {
  if (!textingBoxKey) return null;
  return responses.some((r) => r.key === textingBoxKey && r.checked);
}

/** "whats_your_trade?" -> "Whats your trade?", "pressure_washing" -> "Pressure washing". */
export function humanizeMetaKey(raw: string): string {
  const words = raw.replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

const NAME_KEYS = new Set(["full_name", "name"]);
const FIRST_KEYS = new Set(["first_name"]);
const LAST_KEYS = new Set(["last_name"]);
const PHONE_KEYS = new Set(["phone_number", "phone", "mobile_phone_number", "work_phone_number"]);
const EMAIL_KEYS = new Set(["email", "work_email"]);
// Meta's standard address questions keep these keys on every form, so they map
// with no guessing. Custom questions about place are left as answers.
export const META_ADDRESS_KEYS: Record<string, "line1" | "city" | "state" | "zip"> = {
  street_address: "line1",
  city: "city",
  state: "state",
  zip_code: "zip",
  post_code: "zip",
};
const ADDRESS_KEYS = META_ADDRESS_KEYS;
const ADDRESS_MAX = { line1: 200, city: 100, state: 40 } as const;

/** Name, phone and email questions: never matched to a service or note. */
export function isMetaContactKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    NAME_KEYS.has(lower) ||
    FIRST_KEYS.has(lower) ||
    LAST_KEYS.has(lower) ||
    PHONE_KEYS.has(lower) ||
    EMAIL_KEYS.has(lower)
  );
}

// Custom questions are keyed by their wording ("what_service_do_you_need?").
// Only a question that plainly says what it asks feeds a structured field; the
// answer still shows with every other answer. Vinny's per-form match
// replaces these for connected Pages.
const SERVICE_QUESTION = /(^|[_\s])services?([_\s?]|$)/;
const TIMING_QUESTION = /(^|[_\s])(when|timing|timeline|how_soon)([_\s?']|$)/;
const NOT_A_SERVICE = /address|zip|city|area/;
// A "service" question that asks how they found you or how often, not which
// service: its answer never goes in the customer's text.
const NOT_A_SERVICE_FOR_TEXT = /hear|often|frequency|recurring|ongoing|interested/;
const YES_NO = /^(yes|no|y|n)$/i;
const CUSTOMER_SERVICE_MAX_CHARS = 40;
const CUSTOMER_SERVICE_MAX_WORDS = 5;

/**
 * Whether an answer reads as a service name the customer's text can repeat
 * ("We got your request for house wash."): 40 characters or fewer, five words
 * or fewer, not a yes or no, from a question that isn't about how they heard
 * of the business or how often. Anything else stays with the owner only.
 */
export function isCustomerSafeService(questionKey: string, answer: string): boolean {
  const text = answer.trim();
  if (!text || text.length > CUSTOMER_SERVICE_MAX_CHARS) return false;
  if (text.split(/\s+/).length > CUSTOMER_SERVICE_MAX_WORDS) return false;
  if (YES_NO.test(text)) return false;
  return !NOT_A_SERVICE_FOR_TEXT.test(questionKey.toLowerCase());
}
const NOTE_QUESTION = /(^|[_\s])(message|note|notes|comments?|anything_else)([_\s?]|$)/;

const SERVICES_MAX = 12;
const TIMING_MAX = 80;
const NOTE_MAX = 2000;

const TEST_LEAD_VALUE = /^<test lead/i;
// Loose shape check only; the column caps email at 254 chars.
const EMAIL_SHAPE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/**
 * Split Meta's field_data into contact fields, the standard address, and
 * readable question/answer rows. Phone is normalized to E.164 (the Customer and
 * Lead columns hold 20 chars); anything that isn't a dialable number is
 * dropped, as is a malformed email and a ZIP field with no ZIP or postal code.
 */
export function leadContactFromFields(fields: MetaLead["fieldData"]): LeadContact {
  let name: string | null = null;
  let first: string | null = null;
  let last: string | null = null;
  let phone: string | null = null;
  let email: string | null = null;
  let timing: string | null = null;
  let note: string | null = null;
  let isTest = false;
  const address: NonNullable<LeadContact["address"]> = {};
  const services: string[] = [];
  const customerServices: string[] = [];
  const answers: LeadContact["answers"] = [];

  for (const field of fields) {
    const key = field.name.toLowerCase();
    const value = field.values.join(", ").trim();
    if (!value) continue;
    if (TEST_LEAD_VALUE.test(value)) isTest = true;
    const addressPart = ADDRESS_KEYS[key];
    if (NAME_KEYS.has(key)) name ??= value;
    else if (FIRST_KEYS.has(key)) first ??= value;
    else if (LAST_KEYS.has(key)) last ??= value;
    else if (PHONE_KEYS.has(key)) phone ??= customerPhone(value);
    else if (EMAIL_KEYS.has(key)) {
      const lower = value.toLowerCase();
      if (lower.length <= 254 && EMAIL_SHAPE.test(lower)) email ??= lower;
    } else if (addressPart === "zip") {
      // People type a city or a whole address here; keep only the ZIP.
      const zip = postalCode(value);
      if (zip) address.zip ??= zip;
    } else if (addressPart) {
      address[addressPart] ??= value.slice(0, ADDRESS_MAX[addressPart]);
    } else {
      const question = humanizeMetaKey(field.name);
      const readable = field.values.map(humanizeMetaKey).filter(Boolean);
      const answer = readable.join(", ");
      if (!question || !answer) continue;
      answers.push({ question, answer });
      // "When do you need the service?" asks for a time, not a service.
      if (TIMING_QUESTION.test(key)) timing ??= answer.slice(0, TIMING_MAX);
      else if (SERVICE_QUESTION.test(key) && !NOT_A_SERVICE.test(key)) {
        services.push(...readable);
        customerServices.push(...readable.filter((one) => isCustomerSafeService(key, one)));
      }
      // The customer's own words keep their casing.
      else if (NOTE_QUESTION.test(key)) note ??= value.slice(0, NOTE_MAX);
    }
  }

  if (!name && (first || last)) name = [first, last].filter(Boolean).join(" ");
  if (isTest) name = "Meta test lead";
  return {
    name: name ? name.slice(0, 100) : null,
    phone,
    email,
    answers,
    address: Object.keys(address).length > 0 ? address : null,
    services: [...new Set(services)].slice(0, SERVICES_MAX),
    customerServices: [...new Set(customerServices)].slice(0, SERVICES_MAX),
    timing,
    note,
    isTest,
  };
}

const FORM_ANSWERS_MAX = 30;

/**
 * "From the form" on the lead sheet: every answer but name, phone and email,
 * in the form's order. The question reads as the form asked it (`labels`,
 * from the form's stored questions) or as its key, humanized. Addresses and
 * free text keep the person's own casing; picked options read like words.
 * Owner-facing only.
 */
export function formAnswersFromFields(
  fields: MetaLead["fieldData"],
  labels: ReadonlyMap<string, string> = new Map(),
): Array<{ question: string; answer: string }> {
  const out: Array<{ question: string; answer: string }> = [];
  for (const field of fields) {
    if (isMetaContactKey(field.name)) continue;
    const values = field.values.map((v) => v.trim()).filter(Boolean);
    if (values.length === 0 || values.some((v) => TEST_LEAD_VALUE.test(v))) continue;
    const question = (labels.get(field.name) ?? humanizeMetaKey(field.name)).slice(0, 160);
    const plain =
      Boolean(ADDRESS_KEYS[field.name.toLowerCase()]) || values.some((v) => /\s/.test(v));
    const answer = (plain ? values.join(", ") : values.map(humanizeMetaKey).join(", ")).slice(
      0,
      500,
    );
    if (question && answer) out.push({ question, answer });
    if (out.length >= FORM_ANSWERS_MAX) break;
  }
  return out;
}

/**
 * Service names as the customer text-back lists them, matching the capture
 * form's rule: "House wash" reads as "house wash" mid-sentence, while "I" or an
 * all-caps word ("HVAC tune-up") keeps its casing. Callers pass only
 * `customerServices`, never the form name.
 */
export function servicesForText(names: readonly string[]): string[] {
  return names
    .map((name) => {
      // Customer copy never carries a long dash.
      const trimmed = name.replace(/\s*[\u2013\u2014]\s*/g, ", ").trim();
      return /^[A-Z][a-z]/.test(trimmed) ? trimmed[0]!.toLowerCase() + trimmed.slice(1) : trimmed;
    })
    .filter(Boolean)
    .slice(0, SERVICES_MAX);
}

async function graphGet(
  path: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  const sep = path.includes("?") ? "&" : "?";
  const url =
    `https://graph.facebook.com/${META_GRAPH_VERSION}/${path}` +
    `${sep}access_token=${encodeURIComponent(accessToken)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new MetaLeadFetchError(`network: ${String(err)}`.slice(0, 200), true);
  }
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !data || data.error) {
    const status = response.status;
    const code = (data?.error as { code?: unknown } | undefined)?.code;
    // Never echo the token: the message carries only status and Graph error code.
    throw new MetaLeadFetchError(
      `graph ${status}${code ? ` code ${String(code)}` : ""}`,
      status >= 500 || status === 429,
    );
  }
  return data;
}

/** The form's name, for the text-back when no question names a service. Null on any failure. */
export async function fetchMetaFormName(
  formId: string,
  accessToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string | null> {
  try {
    const data = await graphGet(
      `${encodeURIComponent(formId)}?fields=name`,
      accessToken,
      fetchImpl,
    );
    return str(data.name);
  } catch {
    return null;
  }
}

/**
 * Whether Meta made this lead for testing. Meta's Lead object has no test
 * flag, so two markers are used:
 * 1. The Lead Ads Testing Tool (and an API test lead sent without custom
 *    answers) fills every field with "<test lead: dummy data for ...>".
 * 2. An API test lead (POST /{form_id}/test_leads) can carry real-looking
 *    answers. Meta never ties a test lead to an ad, so a lead with no ad_id is
 *    checked against GET /{form_id}/test_leads (one test lead per form).
 * `is_organic` alone is not a marker: a real person can fill the form from the
 * Page with no ad. Any lookup failure (5xx, 429, timeout, permission) counts
 * the lead as real: a real lead is never held back for this check.
 */
export async function isMetaTestLead(
  lead: Pick<MetaLead, "id" | "adId" | "formId">,
  contact: Pick<LeadContact, "isTest">,
  accessToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  if (contact.isTest) return true;
  if (lead.adId || !lead.formId) return false;
  try {
    const data = await graphGet(
      `${encodeURIComponent(lead.formId)}/test_leads?fields=id&limit=25`,
      accessToken,
      fetchImpl,
    );
    const rows = Array.isArray(data.data) ? data.data : [];
    return rows.some((row) => str((row as { id?: unknown } | null)?.id) === lead.id);
  } catch (err) {
    console.warn("[meta-leadgen] test lead lookup failed; treating as a real lead", {
      leadgenId: lead.id,
      reason: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Where the lead came from, in the same shape storefront leads use. */
export function metaLeadAttribution(lead: MetaLead): StorefrontAttribution {
  const platform = lead.platform?.toLowerCase();
  const source = platform === "ig" ? "instagram" : platform === "fb" ? "facebook" : "meta";
  return parseAttributionInput({
    utmSource: source,
    utmMedium: lead.isOrganic ? "social" : "paid_social",
    utmCampaign: lead.campaignName ?? undefined,
    utmContent: lead.adName ?? undefined,
    utmTerm: lead.adsetName ?? undefined,
  });
}

/** One line for Lead.rawMessage and the Inbox thread. Max 2000 chars. */
export function metaLeadBody(lead: MetaLead, contact: LeadContact): string {
  const where = lead.adName ? `Meta lead ad "${lead.adName}"` : "Meta lead ad";
  const lines = [contact.isTest ? `Test lead from ${where}.` : `New lead from ${where}.`];
  for (const row of contact.answers) {
    const sep = /[?:]$/.test(row.question) ? "" : ":";
    lines.push(`${row.question}${sep} ${row.answer}.`);
  }
  if (contact.email) lines.push(`Email: ${contact.email}`);
  return lines.join(" ").slice(0, 2000);
}
