import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { sendBookingPageKit } from "@/lib/provider/send-booking-page-kit";
import { appNavPath } from "@/lib/village/app-nav";

export const sendBookingPageKitTool = createTool({
  name: "send_booking_page_kit",
  description:
    "Text the owner their booking page link plus the QR code as an image, with one line on where to use each " +
    "(QR on a yard sign or truck window; link in an Instagram story link sticker, Nextdoor, and neighborhood Facebook groups). " +
    "Goes only to the owner in this thread, never to customers. Offer it when get_booking_page_status shows the published page fully set, and when they ask how to get more customers.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return "FAILED: the booking page kit only goes to the business owner.";
    }

    const result = await sendBookingPageKit({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      conversationId: ctx.conversationId,
      channel: ctx.channel,
    });

    switch (result.status) {
      case "sent":
        return "OK: texted the owner their booking link and QR image. Do not paste the link again. Reply in one short line.";
      case "already_sent":
        return "OK: already sent the link and QR image in this conversation turn. Nothing new was sent. Do not paste the link again.";
      case "not_sms":
        return `OK: not a text thread, so nothing was sent. Give them both links in your reply. Booking page: ${result.bookingUrl} QR image (save and print): ${result.qrImageUrl}`;
      case "not_live":
        return `FAILED: the booking page is not live yet, so there is no link or QR. They publish it in the Village app under ${appNavPath("bookingPage")}.`;
      case "no_recipient":
        return "FAILED: could not find the owner's phone for this thread. Nothing was sent.";
      case "failed":
        return `FAILED: the text did not go through (${result.error}). Give them the links instead: ${result.bookingUrl} and QR image ${result.qrImageUrl}`;
    }
  },
});
