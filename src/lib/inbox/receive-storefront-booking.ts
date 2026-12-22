// Turns a public storefront booking-form submission into a real homeowner_dm
// conversation + Needs You task, and pings the provider's phone; the same
// shape a genuine inbound text produces, without a real Blooio round-trip
// (the homeowner submitted a web form, not an SMS).
//
// Called from POST /api/inbox/storefront-booking, which the village app's
// /api/public/providers/[slug]/book route hits (best-effort) right after the
// booking row commits.

import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { isTestLeadPhone } from "@/lib/inbox/test-lead-phone";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import { formatPhoneDisplay } from "@/lib/inbox/format-display-name";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import {
  formatNotifyEmail,
  formatNotifyNote,
  formatNotifyPhotos,
  localizeProviderCopy,
} from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { upsertCrmCustomerForStorefront } from "@/lib/provider/public-write";
import { formatBookingLocationLine } from "@/lib/delivery/booking-location";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

export type ReceiveStorefrontBookingInput = {
  tenantId: string;
  customerName: string;
  customerPhone: string;
  serviceName: string;
  /** ISO datetime of the requested appointment. */
  scheduledAt: string;
  addressLine1?: string;
  /** Full free-text address the customer typed (for unresolved geocode notices). */
  addressFreeText?: string;
  /** Places could not verify the address; ask the provider to correct it. */
  addressUnresolved?: boolean;
  /** public.bookings.id, carried through for cross-repo correlation in logs/metadata. */
  bookingId?: string;
  /** public.customers.id when village (or this path) upserted a CRM row. */
  customerId?: string | null;
  city?: string;
  state?: string;
  zip?: string;
  customerEmail?: string | null;
  quoteRequested?: boolean;
  interests?: string[];
  /** Free-text customer notes / blurb from the booking form. */
  notes?: string | null;
  /** Signed photo URLs from the booking form (max 6). */
  photoUrls?: string[];
};

export type ReceiveStorefrontBookingResult =
  | { ok: true; conversationId: string; taskId: string; smsSent: boolean }
  | { ok: false; reason: string };

/** Deterministic key so a retried submit reuses the same synthetic thread. */
function storefrontBookingBlooioSid(tenantId: string, actorId: string): string {
  return `storefront-booking:${tenantId}:${actorId}`;
}

function normalizeBookingPhotoUrls(urls: string[] | undefined): string[] {
  return (urls ?? []).filter(Boolean).slice(0, 6);
}

function filenameForPhotoUrl(url: string, index: number): string {
  const fallback = `storefront-booking-photo-${index + 1}.jpg`;
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? fallback);
  } catch {
    return fallback;
  }
}

async function ensureStorefrontBookingConversation(opts: {
  tenantId: string;
  actorId: string;
}): Promise<string> {
  const blooioSid = storefrontBookingBlooioSid(opts.tenantId, opts.actorId);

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

function formatBookingDate(scheduledAt: string, timezone: string): string {
  return formatCustomerAppointment(scheduledAt, { timezone });
}

/**
 * Resolve/create the homeowner Actor + a linked homeowner_dm conversation,
 * record the booking request as an inbound message, open a Needs You task,
 * and text the provider's phone so they're notified even if they don't open
 * the app.
 */
export async function receiveStorefrontBooking(
  input: ReceiveStorefrontBookingInput,
): Promise<ReceiveStorefrontBookingResult> {
  const phoneE164 = tryNormalizePhone(input.customerPhone);
  if (!phoneE164) {
    return { ok: false, reason: "invalid_phone" };
  }

  const customerName = input.customerName.trim() || "A homeowner";
  const serviceName = input.serviceName.trim() || "a service";
  const timezone = await getProviderTimezone(input.tenantId, input.state);
  const dateLabel = formatBookingDate(input.scheduledAt, timezone);
  const quoteRequested = input.quoteRequested === true;
  const interests = (input.interests ?? []).filter(Boolean).slice(0, 20);
  const addressUnresolved = input.addressUnresolved === true;
  const addressFreeText =
    input.addressFreeText?.trim() || input.addressLine1?.trim() || "";
  const customerNotes = input.notes?.trim() || "";
  const mediaImageUrls = normalizeBookingPhotoUrls(input.photoUrls);

  // Prefer the CRM id village already upserted; fall back to creating one here
  // so Fix address always has a dossier target.
  let customerId =
    typeof input.customerId === "string" && input.customerId.trim()
      ? input.customerId.trim()
      : null;
  if (addressUnresolved && !customerId) {
    try {
      const upserted = await upsertCrmCustomerForStorefront({
        tenantId: input.tenantId,
        name: customerName,
        phoneE164,
        email: input.customerEmail ?? null,
        addressLine1: input.addressLine1 ?? null,
        city: input.city ?? null,
        state: input.state ?? null,
        zip: input.zip ?? null,
      });
      customerId = upserted.id;
    } catch (err) {
      logger.warn("storefront_booking.crm_upsert_failed", {
        tenantId: input.tenantId,
        err: String(err),
      });
    }
  }

  const unresolvedNotice = addressUnresolved
    ? `We couldn’t geolocate ${customerName}’s address. They entered: "${addressFreeText || "(blank)"}". Use Fix address on this task to confirm it in their customer profile.`
    : null;
  const body = [
    `${customerName} ${quoteRequested ? "requested a quote for" : "booked"} ${serviceName}${quoteRequested ? "." : ` for ${dateLabel}.`}`,
    quoteRequested ? `Preferred start: ${dateLabel}` : null,
    input.addressLine1
      ? `Address: ${formatBookingLocationLine({
          addressLine1: input.addressLine1,
          city: input.city,
          state: input.state,
          zip: input.zip,
        })}`
      : null,
    unresolvedNotice,
    quoteRequested && interests.length > 0
      ? `Interested in: ${interests.join(", ")}`
      : null,
    customerNotes ? `Notes: ${customerNotes}` : null,
    mediaImageUrls.length > 0 ? `Photos: ${mediaImageUrls.length} attached` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const actor = await prisma.actor.upsert({
    where: { phoneE164 },
    update: {},
    create: {
      kind: "homeowner",
      phoneE164,
      firstName: customerName,
      intakeVersion: 1,
    },
    select: { id: true },
  });

  const conversationId = await ensureStorefrontBookingConversation({
    tenantId: input.tenantId,
    actorId: actor.id,
  });

  const now = new Date();
  const inboundMessage = await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "inbound",
      authorActorId: actor.id,
      status: "received",
      body,
      toolCalls: [],
    },
    select: { id: true },
  });
  await Promise.all(
    mediaImageUrls.map((url, index) =>
      prisma.messageAttachment.create({
        data: {
          messageId: inboundMessage.id,
          storageUrl: url,
          filename: filenameForPhotoUrl(url, index),
          mimeType: "image/jpeg",
          sizeBytes: 0,
          exifStripped: true,
        },
      }),
    ),
  );
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastInboundAt: now },
  });

  const preview = body.slice(0, 500);
  await reopenInboxTask({
    tenantId: input.tenantId,
    kind: "callback_requested",
    title: addressUnresolved
      ? `Address needs review: ${customerName}`
      : quoteRequested
        ? `New quote request from ${customerName}`
        : `New booking from ${customerName}`,
    preview,
    referencedConversationId: conversationId,
    subjectActorId: actor.id,
    reason: "new_customer_decision",
  });
  const taskResult = await createInboxTask({
    tenantId: input.tenantId,
    kind: "callback_requested",
    title: addressUnresolved
      ? `Address needs review: ${customerName}`
      : quoteRequested
        ? `New quote request from ${customerName}`
        : `New booking from ${customerName}`,
    preview,
    referencedConversationId: conversationId,
    subjectActorId: actor.id,
    metadata: {
      trigger: "storefront_booking",
      isTest: await isTestLeadPhone(input.tenantId, phoneE164),
      customerName,
      customerPhone: phoneE164,
      customerEmail: input.customerEmail?.trim() || null,
      serviceName,
      scheduledAt: input.scheduledAt,
      bookingId: input.bookingId ?? null,
      customerId,
      quoteRequested,
      interests,
      addressUnresolved,
      addressFreeText: addressFreeText || null,
      notes: customerNotes || null,
      photoCount: mediaImageUrls.length,
    },
  });

  if (!taskResult.ok) {
    logger.warn("storefront_booking.inbox_task_failed", {
      tenantId: input.tenantId,
      reason: taskResult.reason,
    });
    return { ok: false, reason: taskResult.reason };
  }

  if (!taskResult.created) {
    // An open task already exists for this thread; the provider was already
    // notified once; don't re-text them for a duplicate/retried submit.
    return { ok: true, conversationId, taskId: taskResult.taskId, smsSent: false };
  }

  const providerLanguage = await loadProviderPreferredLanguage(input.tenantId);
  const customerEmail = input.customerEmail?.trim() || null;
  const message = localizeProviderCopy(
    quoteRequested ? "notify_storefront_quote_visit" : "notify_storefront_booking",
    providerLanguage,
    {
      name: customerName,
      service: serviceName,
      date: dateLabel,
      phone: formatPhoneDisplay(phoneE164),
      email: formatNotifyEmail(customerEmail, providerLanguage),
      note: formatNotifyNote(customerNotes, providerLanguage),
      photos: formatNotifyPhotos(mediaImageUrls.length, providerLanguage),
    },
  );

  const notifyResult = await notifyProvider({
    tenantId: input.tenantId,
    message,
    mediaImageUrls,
    sourceConversationId: conversationId,
    pendingFacts: {
      referencedConversationId: conversationId,
      customerActorId: actor.id,
      active_customer_name: customerName,
      active_customer_summary: preview,
      conversation_focus_customer_actor_id: actor.id,
      conversation_focus_customer_name: customerName,
    },
  });

  if (!notifyResult.ok) {
    logger.warn("storefront_booking.notify_failed", {
      tenantId: input.tenantId,
      reason: notifyResult.reason,
      taskId: taskResult.taskId,
    });
    return { ok: true, conversationId, taskId: taskResult.taskId, smsSent: false };
  }

  return { ok: true, conversationId, taskId: taskResult.taskId, smsSent: true };
}
