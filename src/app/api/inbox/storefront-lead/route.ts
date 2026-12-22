// POST /api/inbox/storefront-lead
//
// Records a public storefront form submission (message form or quote quiz)
// as an inbound homeowner_dm message, opens a Needs You task, and queues the
// owner's lead text and, for an instant quote, the customer's text-back.
// Called server-to-server from the village app's /api/leads/intake and
// /api/forms/public/submit routes (signed with COMMS_INTERNAL_SECRET) right
// after they create the public.leads row.
//
// Status contract for the caller:
// - 201: recorded; the owner alert is queued (Inngest retries it until sent).
// - 200: the same leadId was already recorded; nothing new was queued twice.
// - 422: the lead cannot be delivered as sent (bad phone, empty body). Do not retry.
// - 503 / 500: the owner alert or customer text-back is NOT safely queued.
//   Retry the same request; every step is keyed by leadId, so a retry never
//   texts anyone twice.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { receiveStorefrontLead } from "@/lib/inbox/receive-storefront-lead";
import { parseLeadDetails } from "@/lib/lead-alerts/lead-details";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const PhotoRefSchema = z.object({
  url: z.string().url().max(2000).optional(),
  fileKey: z.string().min(1).max(1024).optional(),
});

const StorefrontLeadSchema = z.object({
  customerName: z.string().min(1).max(100),
  customerPhone: z.string().min(1).max(40),
  body: z.string().min(1).max(2000),
  leadId: z.string().uuid().optional(),
  customerEmail: z.string().email().max(255).nullable().optional(),
  photoUrls: z.array(z.string().url().max(2000)).max(6).optional(),
  photoRefs: z.array(PhotoRefSchema).max(6).optional(),
  /** Instant quote estimate as the customer saw it, e.g. "$450 to $585". */
  instantQuote: z
    .object({
      estimate: z.string().trim().min(1).max(80),
      /** Short service names for the text ("house siding", "driveway"). */
      services: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
      /**
       * Services the customer picked that have no price yet, which the
       * estimate leaves out. The text names them so none goes unmentioned.
       */
      unpricedServices: z
        .array(z.string().trim().min(1).max(60))
        .max(12)
        .optional(),
    })
    .optional(),
  consentSms: z.boolean().optional(),
  /**
   * No price to send (a request from the owner's own website form, or every
   * service picked is price by text): the customer is texted that the request
   * came in and the owner will text a price.
   */
  requestReceived: z
    .object({
      services: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
    })
    .optional(),
  /**
   * Structured service, estimate (cents), timing, address, and lead source.
   * Parsed separately and field by field (lib/lead-alerts/lead-details.ts):
   * a malformed field drops that field, never the lead.
   */
  leadDetails: z.unknown().optional(),
  /**
   * How the owner prices services with no price. "walkthrough": the text
   * offers to set up a walkthrough instead of promising a price by text.
   * Sent only when it applies; absent means by text.
   */
  unpricedPricing: z.enum(["text", "walkthrough"]).optional(),
  /**
   * A Meta lead ad lead Vinny holds back from texting, by the business's
   * "Only people who tick the texting box" setting: not_ticked (left it
   * empty), no_box (the form has none) or box_unknown (Village couldn't
   * read the form's checkboxes). The owner's text says to call.
   * Sent only with consentSms false.
   */
  textingHeld: z.enum(["not_ticked", "no_box", "box_unknown"]).optional(),
  /**
   * public.provider_leads.id. With textingHeld, an
   * owner who hides contact details in lead texts gets a link to the lead's
   * sheet instead of a bare "give them a call".
   */
  providerLeadId: z.string().uuid().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = StorefrontLeadSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await receiveStorefrontLead({
      tenantId: auth.tenantId,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      body: parsed.data.body,
      leadId: parsed.data.leadId,
      customerEmail: parsed.data.customerEmail,
      photoUrls: parsed.data.photoUrls,
      photoRefs: parsed.data.photoRefs,
      instantQuote: parsed.data.instantQuote,
      consentSms: parsed.data.consentSms,
      requestReceived: parsed.data.requestReceived,
      unpricedPricing: parsed.data.unpricedPricing,
      textingHeld: parsed.data.consentSms === true ? undefined : parsed.data.textingHeld,
      providerLeadId: parsed.data.providerLeadId,
      leadDetails: parseLeadDetails(parsed.data.leadDetails, {
        tenantId: auth.tenantId,
        leadId: parsed.data.leadId,
      }),
    });

    if (!result.ok) {
      return Response.json(result, { status: result.retryable ? 503 : 422 });
    }

    return Response.json(result, { status: result.duplicate ? 200 : 201 });
  } catch (err) {
    logger.error("inbox.storefront_lead.failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error", retryable: true },
      { status: 500 },
    );
  }
}
