// Text the owner their own booking link plus the QR image, into the thread
// they are texting from. Like sendProspectImage this is a reply in the
// owner's own DM, not an outbound send to anyone else: the recipient is
// always the resolved provider actor, never a customer, crew member, or a
// number from message content.

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getLiveBookingPage } from "@/lib/provider/live-booking-page";

/** URL last and alone on its line so iOS unfurls the booking page preview. */
export function bookingPageKitText(bookingUrl: string): string {
  return [
    "Your booking page and QR code.",
    "QR: yard sign or truck window. Link: Instagram story (link sticker), Nextdoor, and neighborhood Facebook groups.",
    bookingUrl,
  ].join("\n");
}

export type BookingPageKitResult =
  | { status: "sent"; bookingUrl: string; qrImageUrl: string }
  | { status: "already_sent"; bookingUrl: string; qrImageUrl: string }
  | { status: "not_sms"; bookingUrl: string; qrImageUrl: string }
  | { status: "not_live" }
  | { status: "no_recipient" }
  | { status: "failed"; bookingUrl: string; qrImageUrl: string; error: string };

export async function sendBookingPageKit(input: {
  tenantId: string;
  actorId: string;
  conversationId: string;
  channel: string;
}): Promise<BookingPageKitResult> {
  const page = await getLiveBookingPage(input.tenantId);
  if (!page) return { status: "not_live" };
  const { bookingUrl, qrImageUrl } = page;

  // App chat and email have no MMS. The agent pastes both links instead.
  if (input.channel !== "sms") return { status: "not_sms", bookingUrl, qrImageUrl };

  // The person texting must be this tenant's provider actor with a phone.
  const owner = await prisma.actor.findFirst({
    where: { id: input.actorId, tenantId: input.tenantId, kind: "provider" },
    select: { phoneE164: true },
  });
  const from = await getSmsSenderAddress(input.tenantId);
  if (!owner?.phoneE164 || !from) return { status: "no_recipient" };

  // One kit per owner message: the turn is the newest inbound text in this
  // thread (stored before the agent runs). A retried tool call in the same
  // turn reports "already sent" instead of texting twice.
  const turn = await prisma.message.findFirst({
    where: { conversationId: input.conversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!turn) return { status: "no_recipient" };
  const prior = await prisma.message.findFirst({
    where: {
      conversationId: input.conversationId,
      direction: "outbound",
      toolCalls: { array_contains: [{ type: "booking_page_kit", turnId: turn.id }] },
    },
    select: { id: true },
  });
  if (prior) return { status: "already_sent", bookingUrl, qrImageUrl };

  const body = bookingPageKitText(bookingUrl);
  const result = await blooioAdapter.sendAttachments({
    fromPhoneE164: from,
    toPhoneE164: owner.phoneE164,
    attachmentUrls: [qrImageUrl],
    text: body,
    idempotencyKey: `booking-page-kit:${input.conversationId}:${turn.id}`,
  });

  await prisma.message.create({
    data: {
      conversationId: input.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: result.status === "accepted" ? "sent" : "failed",
      body,
      blooioMessageSid: result.messageSid || null,
      errorReason: result.error ?? null,
      toolCalls: [{ type: "booking_page_kit", turnId: turn.id, bookingUrl, qrImageUrl }],
    },
    select: { id: true },
  });

  if (result.status !== "accepted") {
    logger.warn("booking_page_kit.send_failed", { tenantId: input.tenantId, error: result.error });
    return { status: "failed", bookingUrl, qrImageUrl, error: result.error ?? "send failed" };
  }
  return { status: "sent", bookingUrl, qrImageUrl };
}
