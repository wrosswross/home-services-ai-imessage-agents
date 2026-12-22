import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { resolveAttachmentUrl } from "@/lib/channels/agentmail/resolve-attachment";
import {
  clearPendingConfirm,
  loadPendingConfirm,
  ownerRepliedSince,
  SAME_TURN_REFUSAL,
  savePendingConfirm,
} from "@/lib/confirm/owner-confirmation";
import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";
import {
  fetchBookingPageStatus,
  isVillageCallError,
  uploadBookingPageLogo,
} from "@/lib/village/booking-page-client";

import { downloadPhoto } from "./download-photo";
import { findOwnerPhoto, type OwnerPhoto } from "./owner-photo";
import { bookingPageAccessError } from "./run-page-change";
import { villageErrorText } from "./village-error-text";

const PENDING_KEY = "pending_booking_page_logo";

/** The owner's own words with the photo, minus the [image: ...] markers. */
function saidItsTheLogo(body: string | null): boolean {
  const words = (body ?? "").replace(/\[(?:image|document):[^\]]*\]/gi, " ");
  return /\blogos?\b/i.test(words);
}

async function upload(ctx: Ctx, photo: OwnerPhoto, replace: boolean): Promise<string> {
  let bytes: Buffer | string;
  try {
    bytes = await downloadPhoto(await resolveAttachmentUrl(photo.storageUrl));
  } catch (err) {
    logger.warn("set_logo.fetch_failed", { tenantId: ctx.tenantId, err: String(err) });
    return "Couldn't download that photo. Ask them to send it again. Nothing was saved.";
  }
  if (typeof bytes === "string") return `${bytes} Nothing was saved.`;

  const result = await uploadBookingPageLogo({
    providerProfileId: ctx.tenantId,
    base64: bytes.toString("base64"),
    fileName: photo.filename.slice(0, 120),
    replace,
  });
  if (isVillageCallError(result)) return villageErrorText("save the logo", result, "saved");
  if (!result.applied) {
    return "They already have a logo, so nothing was saved. Ask if they want to replace it, then call set_logo again.";
  }
  return result.replaced
    ? "OK: New logo saved. It now shows on their booking page, quotes, and invoices."
    : "OK: Logo saved. It now shows on their booking page, quotes, and invoices.";
}

export const setLogo = createTool({
  name: "set_logo",
  description:
    "Save a photo the provider texted as the logo on their booking page, quotes, and invoices. " +
    "Pass the [image: <url>] URL from their message, or omit it to use the photo in their latest message. " +
    "If their message with the photo says it's their logo and they have no logo yet, it saves right away. " +
    "Otherwise the first call saves nothing and tells you to ask (e.g. 'Want this as your logo?'); after they say yes, " +
    "call again with confirmed=true. Never use this for job, receipt, or customer photos.",
  parameters: z.object({
    image: z
      .string()
      .optional()
      .describe("The URL from the [image: <url>] marker in their message. Omit for their latest photo."),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider said yes to using this photo as their logo."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = bookingPageAccessError(ctx);
    if (denied) return denied;

    if (input.confirmed === true) {
      const pending = await loadPendingConfirm<OwnerPhoto>(ctx.conversationId, PENDING_KEY);
      if (!pending) {
        return "There's no logo question waiting. Call set_logo without confirmed first.";
      }
      if (!(await ownerRepliedSince(ctx, pending.issuedAt))) return SAME_TURN_REFUSAL;
      await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
      return upload(ctx, pending.data, true);
    }

    const image =
      typeof input.image === "string" && input.image.trim() ? input.image.trim() : undefined;
    const photo = await findOwnerPhoto(ctx, image);
    if (!photo) {
      return image
        ? "I can only use a photo they texted in this chat, and that one isn't here. Ask them to text the logo again."
        : "There's no recent photo from them. Ask them to text their logo as a photo.";
    }

    const status = await fetchBookingPageStatus(ctx.tenantId);
    // The upload goes to the same Village service, so it would fail the same
    // way. Stop here: guessing "they already have a logo" made the agent tell
    // owners their current logo was still in place when they had none.
    if (isVillageCallError(status)) return villageErrorText("check their logo", status, "saved");
    const hasLogo = status.items.some((i) => i.item === "logo" && i.done);

    if (!hasLogo && saidItsTheLogo(photo.messageBody)) return upload(ctx, photo, false);

    await savePendingConfirm<OwnerPhoto>(ctx.conversationId, PENDING_KEY, {
      issuedAt: Date.now(),
      data: photo,
    });
    return hasLogo
      ? "Nothing saved yet. They already have a logo. Ask: 'Replace your current logo with this photo?' Call set_logo with confirmed=true only after they say yes."
      : "Nothing saved yet. Ask: 'Want this photo as your logo?' Call set_logo with confirmed=true only after they say yes.";
  },
});
