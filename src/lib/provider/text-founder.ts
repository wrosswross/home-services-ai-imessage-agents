// Text the founder when an owner is interested in print with their QR code (door
// hangers, flyers), wants Village set up on the website they already have, or
// wants a time with the founder to set up card payments, and when a lead comes in
// from Village's own Facebook or Instagram form (meta_lead). One text to Avery's cell from the Village
// line, never to anyone else; the founder answers the owner himself. The founder chose a text
// alert over a group text for owners.
//
// SAFETY RULE (same as provider-data.ts): the owner lookup is filtered to
// provider_profile_id = tenantId; tagged-template SQL only.

import { Prisma } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { FOUNDER_PHONE_E164 } from "@/lib/first-session/founder-group";
import { formatPhoneDisplay } from "@/lib/inbox/format-display-name";
import { sendOwnerRequestAlert } from "@/lib/internal-review/send";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { buildBookingUrl } from "@/lib/provider/storefront-url";

export type FounderRequestKind = "door_hangers" | "existing_website" | "payments_setup";

/** What Avery reads, what the owner was told, and the thread's activity line, per request. */
const FOUNDER_REQUESTS: Record<
  FounderRequestKind,
  { ask: (details: string) => string; told: string; summary: (details: string) => string }
> = {
  door_hangers: {
    ask: (d) => `is interested in print with their QR code (door hangers or flyers). They said: "${d}"`,
    told: "They were told you'd be in touch.",
    summary: (d) => `Told Avery they are interested in door hangers or flyers: "${d}"`,
  },
  existing_website: {
    ask: (d) => `wants Village set up on their website: ${d}`,
    told: "They were told you'll text them.",
    summary: (d) => `Sent Avery their website for setup: ${d}`,
  },
  payments_setup: {
    ask: (d) => `wants a time with you to set up card payments. They said: "${d}"`,
    told: "They were told you'll reach out to set up a time.",
    summary: (d) => `Asked Avery to set up a time for card payments: "${d}"`,
  },
};

/** ConversationEvent metadata.kind, so the briefing shows the founder was told. */
export const FOUNDER_ALERT_EVENT_KIND = "founder_alert";

export type TextFounderResult =
  | { status: "sent" }
  | { status: "already_sent" }
  | { status: "emailed" }
  | { status: "failed"; error: string };

type OwnerRow = { business_name: string | null; slug: string | null; first_name: string | null };

async function loadOwner(tenantId: string): Promise<OwnerRow | null> {
  const rows = await prisma.$queryRaw<OwnerRow[]>(Prisma.sql`
    SELECT pp.business_name, pp.slug, u.first_name
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    WHERE pp.id = ${tenantId}::uuid
    LIMIT 1
  `);
  return rows[0] ?? null;
}

/** The text the founder gets. Names the business, the owner, their number, and the ask. */
export function willAlertText(input: {
  kind: FounderRequestKind;
  businessName: string | null;
  firstName: string | null;
  ownerPhoneE164: string;
  details: string;
  pageUrl: string | null;
}): string {
  const who = [input.businessName?.trim() || "An owner", input.firstName?.trim()]
    .filter(Boolean)
    .join(", ");
  const phone = formatPhoneDisplay(input.ownerPhoneE164);
  const request = FOUNDER_REQUESTS[input.kind];
  return [
    `${who} (${phone}) ${request.ask(input.details)}`,
    ...(input.pageUrl ? [`Booking page: ${input.pageUrl}`] : []),
    request.told,
  ].join("\n");
}

export async function textFounder(input: {
  tenantId: string;
  conversationId: string;
  ownerPhoneE164: string;
  kind: FounderRequestKind;
  details: string;
}): Promise<TextFounderResult> {
  // One alert per kind per owner message, so a retried tool call never
  // texts the founder twice. The turn is the newest inbound text in this thread.
  const turn = await prisma.message.findFirst({
    where: { conversationId: input.conversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  const turnId = turn?.id ?? "no-turn";
  const prior = await prisma.conversationEvent.findFirst({
    where: {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      metadata: { path: ["kind"], equals: FOUNDER_ALERT_EVENT_KIND },
      AND: [
        { metadata: { path: ["request"], equals: input.kind } },
        { metadata: { path: ["turnId"], equals: turnId } },
      ],
      // A failed attempt is not "already sent": a retry should try again.
      NOT: { metadata: { path: ["delivered"], equals: "none" } },
    },
    select: { id: true },
  });
  if (prior) return { status: "already_sent" };

  const owner = await loadOwner(input.tenantId);
  const body = willAlertText({
    kind: input.kind,
    businessName: owner?.business_name ?? null,
    firstName: owner?.first_name ?? null,
    ownerPhoneE164: input.ownerPhoneE164,
    details: input.details,
    pageUrl: owner?.slug ? buildBookingUrl(owner.slug) : null,
  });

  const sent = await sendToFounder({
    body,
    idempotencyKey: `founder-alert:${input.conversationId}:${turnId}:${input.kind}`,
    emailSubject: `Owner request: ${input.kind}`,
    logContext: { tenantId: input.tenantId },
  });

  await prisma.conversationEvent.create({
    data: {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      kind: "status_change",
      summary: FOUNDER_REQUESTS[input.kind].summary(input.details),
      metadata: {
        kind: FOUNDER_ALERT_EVENT_KIND,
        request: input.kind,
        turnId,
        delivered: sent.delivered,
        ...(sent.messageSid ? { blooioMessageSid: sent.messageSid } : {}),
      },
    },
  });

  return resultFor(sent);
}

type FounderDelivery = {
  delivered: "sms" | "email" | "none";
  messageSid?: string;
  error?: string;
};

const resultFor = (sent: FounderDelivery): TextFounderResult =>
  sent.delivered === "sms"
    ? { status: "sent" }
    : sent.delivered === "email"
      ? { status: "emailed" }
      : { status: "failed", error: sent.error ?? "send failed" };

/**
 * One text to Avery's cell from the Village line. When the text can't go,
 * the internal email carries it, so the alert still reaches him.
 */
async function sendToFounder(input: {
  body: string;
  idempotencyKey: string;
  emailSubject: string;
  logContext: Record<string, unknown>;
}): Promise<FounderDelivery> {
  const from = await getSmsSenderAddress(VILLAGE_HOUSE_TENANT_ID);
  const sent = from
    ? await blooioAdapter.send({
        fromPhoneE164: from,
        toPhoneE164: FOUNDER_PHONE_E164,
        body: input.body,
        idempotencyKey: input.idempotencyKey,
      })
    : { messageSid: "", status: "failed" as const, error: "sms_route_missing" };
  if (sent.status === "accepted") return { delivered: "sms", messageSid: sent.messageSid };

  logger.error("text_founder.send_failed", { ...input.logContext, error: sent.error });
  try {
    await sendOwnerRequestAlert({ subject: input.emailSubject, body: input.body });
    return { delivered: "email", error: sent.error };
  } catch (err) {
    logger.error("text_founder.email_failed", { ...input.logContext, err: String(err) });
    return { delivered: "none", error: sent.error ?? "send failed" };
  }
}

/** ConversationEvent metadata.request for a Facebook lead alert. */
export const META_LEAD_FOUNDER_REQUEST = "meta_lead";

/**
 * Avery's alert for a lead from Village's own Facebook or Instagram form (Dec
 * 3 2026): who it is and whether Village texted them. `leadKey` (the admin
 * account id) makes a retried job text the founder once. The event lands on the
 * lead's house thread when there is one, so the briefing shows Avery knows.
 */
export async function textFounderMetaLead(input: {
  leadKey: string;
  platform: "fb" | "ig";
  body: string;
  conversationId: string | null;
  summary: string;
}): Promise<TextFounderResult> {
  const sent = await sendToFounder({
    body: input.body,
    idempotencyKey: `founder-alert:meta-lead:${input.leadKey}`,
    emailSubject: input.platform === "ig" ? "New Instagram lead" : "New Facebook lead",
    logContext: { leadKey: input.leadKey },
  });
  if (input.conversationId) {
    try {
      await prisma.conversationEvent.create({
        data: {
          tenantId: VILLAGE_HOUSE_TENANT_ID,
          conversationId: input.conversationId,
          kind: "status_change",
          summary: input.summary,
          metadata: {
            kind: FOUNDER_ALERT_EVENT_KIND,
            request: META_LEAD_FOUNDER_REQUEST,
            delivered: sent.delivered,
            ...(sent.messageSid ? { blooioMessageSid: sent.messageSid } : {}),
          },
        },
      });
    } catch (err) {
      logger.error("text_founder.meta_lead_event_failed", { leadKey: input.leadKey, err: String(err) });
    }
  }
  return resultFor(sent);
}
