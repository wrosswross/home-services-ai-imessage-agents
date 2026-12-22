import "server-only";

import type { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { extractUsZip } from "@/records/lib/customers/contact-fields";
import {
  resolveOrCreateCustomer,
  type ResolveOrCreateCustomerInput,
} from "@/records/lib/customers/resolve-or-create";
import { captureLeadSafely } from "@/records/lib/provider-leads/capture";
import { deliverStorefrontLead } from "@/records/lib/comms/deliver-storefront-lead";
import { createNotification } from "@/records/lib/notifications";
import { completeKey, releaseKey, reserveKey } from "@/records/lib/idempotency/reserve-key";
import { buildStorefrontLeadDetails } from "@/records/lib/leads/storefront-lead-details";
import { toPrismaAttribution } from "@/records/lib/storefront/attribution";
import { matchCustomerWithinProvider } from "@/records/lib/forms/match-customer";
import { recordMetaLeadReceipt } from "@/records/lib/meta/lead-receipts";
import { queueMetaResults } from "@/records/lib/meta/results/queue";
import { findFormRouteForLead } from "@/records/lib/meta/connect/form-routes";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { raiseBoxUnknownOnce } from "@/records/lib/meta/health/box-unknown";
import { processVillageProspectLead, prospectFieldsFromForm } from "@/records/lib/meta/village-prospect-lead";
import {
  applyFormRoute,
  storedQuestions,
  type AnswerServiceMap,
  type QuestionMap,
  type RouteOverrides,
} from "@/records/lib/meta/connect/form-match";
import {
  fetchMetaFormName,
  fetchMetaLead,
  formAnswersFromFields,
  isMetaTestLead,
  leadContactFromFields,
  metaLeadAttribution,
  metaLeadBody,
  MetaLeadFetchError,
  servicesForText,
  textingBoxTicked as readTextingBoxTicked,
  type LeadContact,
  type MetaLead,
  type LeadgenChange,
} from "@/records/lib/meta/lead-ads";

export const META_LEAD_IDEMPOTENCY_TOOL = "meta_leadgen";

export type MetaLeadAdsConfig = {
  /** Page access token with leads_retrieval. */
  pageAccessToken: string;
  /** The Village provider account whose Inbox receives these leads. */
  providerProfileId: string;
  /** The Page's meta_page_connections row; null for Village's own Page (env config). */
  connectionId: string | null;
  /**
   * Who Vinny texts first (decision 13): "all" texts everyone who leaves a
   * number (the default); "checkbox" only people who tick the form's texting
   * box. The env account has no setting, so it is "all".
   */
  textingMode: MetaTextingMode;
};

export type MetaTextingMode = "all" | "checkbox";

export type ProcessOutcome =
  | { status: "delivered"; leadId: string }
  /**
   * Village's own Page: an operator prospect in /admin/pipeline, handed to
   * comms' prospect agent, plus a card on Avery's Leads board. No Lead row.
   */
  | { status: "prospect"; adminAccountId: string; willText: boolean }
  | { status: "duplicate" }
  | { status: "no_phone"; leadId: string }
  /** Meta's testing tool or an API test lead: no lead, no text. */
  | { status: "test" }
  /** The connector switched this form off on the connect page: no lead, no text. */
  | { status: "form_off" }
  | { status: "retry_later"; reason: string }
  | { status: "failed"; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Reads the three env vars; null until all of them are set. */
export function readMetaLeadAdsConfig(): MetaLeadAdsConfig | null {
  const pageAccessToken = process.env.META_PAGE_ACCESS_TOKEN?.trim();
  const providerProfileId = process.env.META_LEADS_PROVIDER_PROFILE_ID?.trim();
  if (!pageAccessToken || !providerProfileId || !UUID.test(providerProfileId)) return null;
  return { pageAccessToken, providerProfileId, connectionId: null, textingMode: "all" };
}

/**
 * Whether the customer gets Vinny's first reply, by the business's texting
 * mode. `textingBoxTicked` is null until forms are mapped, so a
 * checkbox-mode business never texts an unmapped lead; the owner calls.
 */
export function metaLeadConsentSms(
  textingMode: MetaTextingMode,
  textingBoxTicked: boolean | null,
): boolean {
  return textingMode === "all" || textingBoxTicked === true;
}

/**
 * Why Vinny holds back the first text, or null when he texts. Under "Only
 * people who tick the texting box", a lead who left it empty is not_ticked; a
 * form Village read and found no texting box on is no_box; a form whose
 * checkboxes Village couldn't read (Meta wouldn't say, or a form not synced
 * yet) is box_unknown. Every held lead goes to the owner to call,
 * and the owner's text says which. Never a guess toward texting: the owner
 * chose consent by the box.
 */
export function metaLeadTextingHeld(
  textingMode: MetaTextingMode,
  textingBoxTicked: boolean | null,
  boxRead = true,
): "not_ticked" | "no_box" | "box_unknown" | null {
  if (metaLeadConsentSms(textingMode, textingBoxTicked)) return null;
  if (textingBoxTicked === false) return "not_ticked";
  return boxRead ? "no_box" : "box_unknown";
}

const ANSWERS_MAX = 16;

const realValue = (value: string | null | undefined): string | null =>
  value && !/test lead/i.test(value) ? value : null;
const SERVICE_HEADLINE_MAX = 100;

const addressLine = (address: LeadContact["address"]): string | null => {
  if (!address) return null;
  const line = [address.line1, address.city, [address.state, address.zip].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  return line ? line.slice(0, 500) : null;
};

/**
 * Phone first, then email (decision 12); only rows that share one of them are
 * read. `emailUsedByOther` is set when the phone matched one customer and the
 * lead's email belongs to a different one, so the match is not given it.
 */
async function matchExistingCustomer(
  providerProfileId: string,
  contact: Pick<LeadContact, "phone" | "email">,
): Promise<{ id: string; emailUsedByOther: boolean } | null> {
  const filters: Prisma.CustomerWhereInput[] = [];
  if (contact.phone) {
    const digits = contact.phone.replace(/\D/g, "");
    filters.push({ phone: contact.phone });
    if (digits.length >= 10) filters.push({ phone: { endsWith: digits.slice(-10) } });
  }
  if (contact.email) filters.push({ email: { equals: contact.email, mode: "insensitive" } });
  if (filters.length === 0) return null;
  const candidates = await prisma.customer.findMany({
    where: { providerProfileId, OR: filters },
    select: { id: true, email: true, phone: true },
    take: 20,
  });
  const matched = matchCustomerWithinProvider(candidates, contact);
  if (!matched) return null;
  const email = contact.email?.toLowerCase();
  const emailUsedByOther = Boolean(
    email && candidates.some((c) => c.id !== matched.id && c.email?.trim().toLowerCase() === email),
  );
  return { id: matched.id, emailUsedByOther };
}

/**
 * A connected Page's form route: "form_off" when the connector
 * switched the form off, the answers read through Vinny's one-time match, or
 * null (Village's own Page, a form not seen yet, no match, or a failed
 * lookup), which keeps lead-ads.ts's own reading.
 */
type LeadFormRoute = Awaited<ReturnType<typeof findFormRouteForLead>>;

async function routeOverridesFor(
  route: LeadFormRoute,
  fields: Array<{ name: string; values: string[] }>,
  providerProfileId: string,
): Promise<RouteOverrides | "form_off" | null> {
  if (!route) return null;
  if (!route.enabled) return "form_off";
  const map = {
    questionMap: (route.questionMap ?? {}) as QuestionMap,
    answerServiceMap: (route.answerServiceMap ?? {}) as AnswerServiceMap,
  };
  const serviceIds = [
    ...new Set(Object.values(map.answerServiceMap).filter((v): v is string => !!v)),
  ];
  let names = new Map<string, string>();
  if (serviceIds.length > 0) {
    try {
      const rows = await prisma.providerService.findMany({
        where: { providerProfileId, id: { in: serviceIds } },
        select: { id: true, name: true },
      });
      names = new Map(rows.map((r) => [r.id, r.name]));
    } catch {
      // Without names the answers still read as the customer wrote them.
    }
  }
  return applyFormRoute(fields, map, names);
}

/** Prisma's "The provided value for the column is too long" (P2000). */
const isValueTooLong = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === "P2000";

/**
 * The lead's customer row, never the reason a lead fails on one bad field.
 * resolveOrCreateCustomer normalizes what it writes; if a column limit still
 * rejects the insert, the address goes first, then the customer, and the lead
 * and Vinny's first reply still go out.
 * Any other error (the database is down) still fails the lead so Meta retries.
 */
/**
 * The card on Avery's Leads board for a lead from Village's own Page: a
 * lead-only customer and an open "Facebook ad" or "Instagram ad" lead, as a
 * connected Page's lead gets. Best-effort: a failure here never costs the
 * prospect their text. Null when there's no card.
 */
async function villageLeadBoardCard(
  providerProfileId: string,
  leadgenId: string,
  lead: MetaLead,
  contact: LeadContact,
): Promise<string | null> {
  try {
    const match = await matchExistingCustomer(providerProfileId, contact);
    const customerId = await customerForLead(leadgenId, {
      providerProfileId,
      customerId: match?.id ?? null,
      name: contact.name ?? "Meta lead",
      email: match?.emailUsedByOther ? null : contact.email,
      phone: contact.phone,
      addressLine1: contact.address?.line1 ?? null,
      city: contact.address?.city ?? null,
      state: contact.address?.state ?? null,
      zip: contact.address?.zip ?? null,
      leadOnly: true,
    });
    if (!customerId) return null;
    const attribution = metaLeadAttribution(lead);
    const captured = await captureLeadSafely({
      providerProfileId,
      customerId,
      source: "lead_ad",
      serviceSummary: prospectFieldsFromForm(lead.fieldData, contact).trade,
      utm: {
        utmSource: attribution.utmSource,
        utmMedium: attribution.utmMedium,
        utmCampaign: attribution.utmCampaign,
        utmContent: attribution.utmContent,
        utmTerm: attribution.utmTerm,
      },
      moveText: metaLeadBody(lead, contact),
    });
    return captured?.leadId ?? null;
  } catch (err) {
    console.error("[meta-leadgen] Village lead board card failed", { leadgenId, err });
    return null;
  }
}

async function customerForLead(
  leadgenId: string,
  input: ResolveOrCreateCustomerInput,
): Promise<string | null> {
  try {
    return await resolveOrCreateCustomer(input);
  } catch (err) {
    if (!isValueTooLong(err)) throw err;
    console.error("[meta-leadgen] customer field too long; retrying without the address", {
      leadgenId,
      err: String(err).slice(0, 300),
    });
  }
  try {
    return await resolveOrCreateCustomer({
      ...input,
      addressLine1: null,
      city: null,
      state: null,
      zip: null,
    });
  } catch (err) {
    if (!isValueTooLong(err)) throw err;
    console.error("[meta-leadgen] customer field too long; lead goes on without one", {
      leadgenId,
      err: String(err).slice(0, 300),
    });
    return null;
  }
}

/**
 * One Meta lead -> one Village Lead in the configured owner's Inbox, which
 * texts the owner through comms (Blooio) like any storefront lead. Keyed by
 * leadgen_id so Meta's webhook retries never text twice.
 */
export async function processMetaLead(
  change: LeadgenChange,
  config: MetaLeadAdsConfig,
  deps: {
    fetch?: typeof fetch;
    /** "sweep" when the daily check or a reconnect pulled the lead in. */
    receivedVia?: "webhook" | "sweep";
  } = {},
): Promise<ProcessOutcome> {
  const keyRef = {
    providerProfileId: config.providerProfileId,
    toolName: META_LEAD_IDEMPOTENCY_TOOL,
    key: change.leadgenId,
  };
  const reservation = await reserveKey(keyRef);
  if (!reservation.reserved) return { status: "duplicate" };

  try {
    const owner = await prisma.providerProfile.findUnique({
      where: { id: config.providerProfileId },
      select: { id: true, userId: true },
    });
    if (!owner) {
      await releaseKey(keyRef);
      return { status: "failed", reason: "provider_profile_not_found" };
    }

    const lead = await fetchMetaLead(change.leadgenId, config.pageAccessToken, deps.fetch);
    const contact = leadContactFromFields(lead.fieldData);
    const formId = lead.formId ?? change.formId;
    const route =
      config.connectionId && formId
        ? await findFormRouteForLead(config.connectionId, formId)
        : null;
    const overrides = await routeOverridesFor(route, lead.fieldData, owner.id);
    if (overrides && overrides !== "form_off") {
      if (overrides.services.length > 0) {
        contact.services = overrides.services;
        contact.customerServices = overrides.customerServices;
      }
      contact.timing = overrides.timing ?? contact.timing;
      contact.note = overrides.note ?? contact.note;
      if (!contact.address?.line1 && overrides.fullAddress) {
        contact.address = { ...(contact.address ?? {}), line1: overrides.fullAddress };
      }
      if (!contact.address?.zip && overrides.zip) {
        contact.address = { ...(contact.address ?? {}), zip: overrides.zip };
      }
    }
    if (await isMetaTestLead(lead, contact, config.pageAccessToken, deps.fetch)) {
      // Proves routing without a lead, a customer, or a text (decision 14).
      console.info("[meta-leadgen] test lead received, not delivered", {
        leadgenId: change.leadgenId,
        pageId: change.pageId,
        formId: lead.formId ?? change.formId,
      });
      await recordMetaLeadReceipt({
        change,
        lead,
        connectionId: config.connectionId,
        isTest: true,
        receivedVia: deps.receivedVia,
      });
      if (config.connectionId) {
        // The connect page's test step reads this to show where it landed.
        await recordMetaConnectionEvent({
          providerProfileId: owner.id,
          connectionId: config.connectionId,
          kind: "test_lead",
          detail: {
            phase: "received",
            leadgenId: change.leadgenId,
            formId: formId ?? null,
            // Meta fills an API test lead with "<test lead: dummy data ...>"; show none of that.
            service: realValue(contact.services[0]),
            address: realValue(addressLine(contact.address)),
            // For the preview of Vinny's reply: only what a real lead's text could name.
            customerServices: servicesForText(contact.customerServices).filter(
              (name) => realValue(name) !== null,
            ),
            addressLine1: realValue(contact.address?.line1),
          },
        });
      }
      await completeKey(keyRef, { test: true });
      return { status: "test" };
    }
    // After the test check, so a test lead on a switched-off form is still
    // marked as a test (it never counts in the owner's leads this month).
    if (overrides === "form_off") {
      await recordMetaLeadReceipt({
        change,
        lead,
        connectionId: config.connectionId,
        isTest: false,
        receivedVia: deps.receivedVia,
      });
      await completeKey(keyRef, { formOff: true });
      return { status: "form_off" };
    }

    // Village's own Page (the env config; a connected business always has a
    // connection id) is an owner asking about Village: comms' prospect agent
    // texts them. The founder also works these leads from his own Leads
    // board, like any owner, so the lead gets a card there. The
    // card is the only thing his account gets: no Lead row, no Vinny text,
    // no owner text. The daily sweep only pulls connected Pages today, so a
    // "sweep" lead reaches here only if Village's Page gets a sweep of its own.
    if (config.connectionId === null) {
      const receivedVia = deps.receivedVia ?? "webhook";
      const providerLeadId = await villageLeadBoardCard(owner.id, change.leadgenId, lead, contact);
      const prospect = await processVillageProspectLead({
        lead,
        contact,
        noteAuthorUserId: owner.userId,
        receivedVia,
        // Always his account: a customer row made before a failed card would
        // otherwise make comms skip them as his customer.
        mirrorProviderProfileId: owner.id,
      });
      await recordMetaLeadReceipt({
        change,
        lead,
        connectionId: null,
        isTest: false,
        formName: formId ? await fetchMetaFormName(formId, config.pageAccessToken, deps.fetch) : null,
        answers: formAnswersFromFields(lead.fieldData),
        providerLeadId,
        receivedVia,
      });
      await completeKey(keyRef, { adminAccountId: prospect.adminAccountId });
      return {
        status: "prospect",
        adminAccountId: prospect.adminAccountId,
        willText: prospect.willText,
      };
    }

    const attribution = metaLeadAttribution(lead);
    const body = metaLeadBody(lead, contact);
    const name = contact.name ?? "Meta lead";

    // For the owner, a question that names a service wins, else the form's
    // name stands in. The customer's text only ever names customer-safe
    // answers: never the form name ("Untitled form 11/28/2026").
    let services = contact.services;
    const formName =
      route?.formName ??
      (formId ? await fetchMetaFormName(formId, config.pageAccessToken, deps.fetch) : null);
    if (services.length === 0 && formName) services = [formName];

    // Who Vinny texts first (decision 13). The texting box is a custom
    // disclaimer checkbox, read by the key the form sync found.
    const ticked = readTextingBoxTicked(route?.textingBoxKey, lead.disclaimerResponses);
    const consentSms = metaLeadConsentSms(config.textingMode, ticked);
    const textingHeld = contact.phone
      ? metaLeadTextingHeld(config.textingMode, ticked, Boolean(route?.textingBoxReadAt))
      : null;
    const labels = new Map(
      storedQuestions(route?.questions).flatMap((q) =>
        q.label ? [[q.key, q.label]] : [],
      ) as Array<[string, string]>,
    );
    const answers = formAnswersFromFields(lead.fieldData, labels);

    const match = await matchExistingCustomer(owner.id, contact);
    const customerId = await customerForLead(change.leadgenId, {
      providerProfileId: owner.id,
      customerId: match?.id ?? null,
      name,
      // A phone match never takes an email another customer already uses.
      email: match?.emailUsedByOther ? null : contact.email,
      phone: contact.phone,
      addressLine1: contact.address?.line1 ?? null,
      city: contact.address?.city ?? null,
      state: contact.address?.state ?? null,
      zip: contact.address?.zip ?? null,
      leadOnly: true,
    });

    const zip = extractUsZip(contact.address?.zip)?.slice(0, 5);
    const row = await prisma.lead.create({
      data: {
        phone: (contact.phone ?? "").slice(0, 20),
        rawMessage: body,
        homeownerName: name,
        homeownerEmail: contact.email,
        homeownerAddress: addressLine(contact.address),
        ...(zip ? { classifiedZip: zip } : {}),
        sourceChannel: "meta_lead_ad",
        sourceProviderId: owner.id,
        matchedProviderId: owner.id,
        matchedAt: new Date(),
        status: "contacted",
        ticketStatus: "matched",
        ...toPrismaAttribution(attribution),
      },
    });

    // Before the owner's text, so a held lead's text can link to it.
    const providerLead = customerId
      ? await captureLeadSafely({
          providerProfileId: owner.id,
          customerId,
          source: "lead_ad",
          serviceSummary: services.join(", ").slice(0, 200) || null,
          utm: {
            utmSource: attribution.utmSource,
            utmMedium: attribution.utmMedium,
            utmCampaign: attribution.utmCampaign,
            utmContent: attribution.utmContent,
            utmTerm: attribution.utmTerm,
          },
          moveText: body,
        })
      : null;

    if (contact.phone) {
      const leadDetails = buildStorefrontLeadDetails({
        selectedServiceName: services.join(", ").slice(0, SERVICE_HEADLINE_MAX) || null,
        message: contact.note,
        address: contact.address
          ? {
              addressLine1: contact.address.line1 ?? null,
              city: contact.address.city ?? null,
              state: contact.address.state ?? null,
              zip: contact.address.zip ?? null,
            }
          : null,
        attribution,
      });
      // Retries inline, then durably; never throws.
      await deliverStorefrontLead({
        providerProfileId: owner.id,
        leadId: row.id,
        payload: {
          customerName: name,
          customerPhone: contact.phone,
          ...(contact.email ? { customerEmail: contact.email } : {}),
          body,
          leadId: row.id,
          // Same as a contact form with no price: comms texts the customer that
          // the request came in (its existing composer), when they may be texted.
          requestReceived: { services: servicesForText(contact.customerServices) },
          consentSms,
          // The owner's text says why Vinny didn't text, so they call.
          ...(textingHeld ? { textingHeld } : {}),
          // Comms links a held lead's text to its sheet when the owner hides contact details.
          ...(providerLead?.leadId ? { providerLeadId: providerLead.leadId } : {}),
          leadDetails: {
            ...leadDetails,
            ...(contact.timing ? { timing: contact.timing } : {}),
            ...(contact.answers.length > 0
              ? {
                  // Comms' limits: 16 rows, 160-char questions, 200-char answers.
                  answers: contact.answers.slice(0, ANSWERS_MAX).map((a) => ({
                    question: a.question.slice(0, 160),
                    answer: a.answer.slice(0, 200),
                  })),
                }
              : {}),
          },
        },
      });
    }

    await recordMetaLeadReceipt({
      change,
      lead,
      connectionId: config.connectionId,
      isTest: false,
      textingBoxTicked: ticked,
      textingHeld,
      formName,
      answers,
      providerLeadId: providerLead?.leadId ?? null,
      legacyLeadId: row.id,
      receivedVia: deps.receivedVia,
    });
    // Results back to Meta: the Lead event. Never throws.
    if (config.connectionId && providerLead?.leadId) await queueMetaResults(owner.id, "lead");

    if (textingHeld === "box_unknown" && config.connectionId && formId) {
      await raiseBoxUnknownOnce({
        providerProfileId: owner.id,
        connectionId: config.connectionId,
        formId,
        formName: formName ?? null,
      });
    }

    try {
      await createNotification({
        userId: owner.userId,
        type: "quote_request",
        title: "New Meta lead",
        body: `${name}${contact.phone ? ` (${contact.phone})` : ""}: ${body}`.slice(0, 300),
        data: { lead_id: row.id, customer_id: customerId, source: "meta_lead_ad" },
        dedupKey: `meta_lead:${change.leadgenId}`,
        pushOnCreate: true,
      });
    } catch (err) {
      console.error("[meta-leadgen] notification failed", { leadId: row.id, err });
    }

    await completeKey(keyRef, { leadId: row.id });
    return contact.phone
      ? { status: "delivered", leadId: row.id }
      : { status: "no_phone", leadId: row.id };
  } catch (err) {
    await releaseKey(keyRef);
    if (err instanceof MetaLeadFetchError) {
      return err.retryable
        ? { status: "retry_later", reason: err.message }
        : { status: "failed", reason: err.message };
    }
    return { status: "retry_later", reason: String(err).slice(0, 200) };
  }
}
