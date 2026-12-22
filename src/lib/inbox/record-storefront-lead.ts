// Writes the customer's side of a storefront lead once per lead: homeowner
// actor, the storefront homeowner_dm thread, the inbound message and photos,
// and a receipt keyed by public.leads.id so a retried submit reuses them.

import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type StorefrontLeadPhotoRef = {
  url?: string;
  fileKey?: string;
};

export type RecordedLead = {
  /** True when this lead was already recorded (a retried POST). */
  duplicate: boolean;
  conversationId: string;
  customerActorId: string;
  inboundMessageId: string;
};

export type RecordLeadInput = {
  tenantId: string;
  leadId?: string;
  phoneE164: string;
  customerName: string;
  body: string;
  photoRefs: StorefrontLeadPhotoRef[];
};

/** Deterministic key so a retried submit reuses the same synthetic thread. */
export function storefrontLeadBlooioSid(tenantId: string, actorId: string): string {
  return `storefront-lead:${tenantId}:${actorId}`;
}

/** Up to six photos; explicit refs win over bare URLs. */
export function normalizePhotoRefs(input: {
  photoRefs?: StorefrontLeadPhotoRef[];
  photoUrls?: string[];
}): StorefrontLeadPhotoRef[] {
  const explicitRefs = (input.photoRefs ?? [])
    .filter((ref) => ref.url || ref.fileKey)
    .slice(0, 6);

  if (explicitRefs.length > 0) return explicitRefs;

  return (input.photoUrls ?? []).slice(0, 6).map((url) => ({ url }));
}

function filenameForPhoto(ref: StorefrontLeadPhotoRef, index: number): string {
  const fallback = `storefront-photo-${index + 1}.jpg`;
  const source = ref.fileKey ?? ref.url;
  if (!source) return fallback;

  try {
    const path = source.startsWith("http") ? new URL(source).pathname : source;
    return decodeURIComponent(path.split("/").filter(Boolean).pop() ?? fallback);
  } catch {
    return fallback;
  }
}

async function ensureStorefrontLeadConversation(opts: {
  tenantId: string;
  actorId: string;
}): Promise<string> {
  const blooioSid = storefrontLeadBlooioSid(opts.tenantId, opts.actorId);

  const existing = await prisma.conversation.findUnique({
    where: { blooioSid },
    select: { id: true, active: true },
  });

  if (existing) {
    if (!existing.active) {
      await prisma.conversation.update({
        where: { id: existing.id },
        data: { active: true },
      });
    }
    return existing.id;
  }

  const conversation = await prisma.conversation.create({
    data: {
      tenantId: opts.tenantId,
      mode: "homeowner_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid,
      // Marks this thread as having arrived via this provider's storefront ,
      // same field the contact-token SMS flow sets, so tools like
      // get_provider_contact / check_scheduling_availability work here too.
      linkedProviderProfileId: opts.tenantId,
      active: true,
    },
    select: { id: true },
  });

  await prisma.conversationParticipant.create({
    data: {
      conversationId: conversation.id,
      actorId: opts.actorId,
      role: "homeowner",
    },
  });

  return conversation.id;
}

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

async function findReceipt(tenantId: string, leadId: string) {
  return prisma.storefrontLeadReceipt.findUnique({
    where: { tenantId_leadId: { tenantId, leadId } },
    select: { conversationId: true, customerActorId: true, inboundMessageId: true },
  });
}

/**
 * Write the customer's side (actor, thread, inbound message, photos) once per
 * lead. A retry for a lead with a receipt reuses what the first attempt wrote.
 */
export async function recordStorefrontLead(input: RecordLeadInput): Promise<RecordedLead> {
  if (input.leadId) {
    const receipt = await findReceipt(input.tenantId, input.leadId);
    if (receipt) return { duplicate: true, ...receipt };
  }

  // phoneE164 is globally unique across actors, safe idempotent upsert
  // against an actor that may already exist from a prior real inbound text.
  const actor = await prisma.actor.upsert({
    where: { phoneE164: input.phoneE164 },
    update: {},
    create: {
      kind: "homeowner",
      phoneE164: input.phoneE164,
      firstName: input.customerName,
      intakeVersion: 1,
    },
    select: { id: true },
  });

  const conversationId = await ensureStorefrontLeadConversation({
    tenantId: input.tenantId,
    actorId: actor.id,
  });

  const inboundMessage = await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "inbound",
      authorActorId: actor.id,
      status: "received",
      body: input.body,
      toolCalls: [],
    },
    select: { id: true },
  });
  await Promise.all(
    input.photoRefs.map((ref, index) =>
      prisma.messageAttachment.create({
        data: {
          messageId: inboundMessage.id,
          storageUrl: ref.url ?? ref.fileKey ?? "",
          filename: filenameForPhoto(ref, index),
          mimeType: "image/jpeg",
          sizeBytes: 0,
          exifStripped: true,
        },
      }),
    ),
  );
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastInboundAt: new Date() },
  });

  const recorded = {
    duplicate: false,
    conversationId,
    customerActorId: actor.id,
    inboundMessageId: inboundMessage.id,
  };
  if (!input.leadId) return recorded;

  try {
    await prisma.storefrontLeadReceipt.create({
      data: {
        tenantId: input.tenantId,
        leadId: input.leadId,
        conversationId,
        customerActorId: actor.id,
        inboundMessageId: inboundMessage.id,
      },
      select: { id: true },
    });
    return recorded;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // Two requests for one lead ran at once. The other one owns the lead;
    // this request's inbound copy stays in the thread as an extra message.
    const receipt = await findReceipt(input.tenantId, input.leadId);
    if (!receipt) throw err;
    logger.warn("storefront_lead.concurrent_duplicate", {
      tenantId: input.tenantId,
      leadId: input.leadId,
    });
    return { duplicate: true, ...receipt };
  }
}

