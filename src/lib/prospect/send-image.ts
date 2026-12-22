// Send one image (route map, customer map, reviews card) into the prospect's
// thread mid-turn, so it lands just before the agent's text reply. Recipient is
// always the draft's own phone: this is a reply in their thread, not an
// outbound send to anyone else.

import type { ProviderSignupDraft } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function sendProspectImage(input: {
  draft: ProviderSignupDraft;
  imageUrl: string;
  /** What the image is, for the thread history the agent reads back. */
  label: string;
  idempotencyKey: string;
}): Promise<boolean> {
  const from = await getSmsSenderAddress(VILLAGE_HOUSE_TENANT_ID);
  if (!from) return false;
  const result = await blooioAdapter.sendAttachments({
    fromPhoneE164: from,
    toPhoneE164: input.draft.phoneE164,
    attachmentUrls: [input.imageUrl],
    idempotencyKey: input.idempotencyKey,
  });
  if (input.draft.conversationId) {
    await prisma.message.create({
      data: {
        conversationId: input.draft.conversationId,
        channel: "sms",
        direction: "outbound",
        authorActorId: null,
        status: result.status === "accepted" ? "sent" : "failed",
        body: `[${input.label}]`,
        blooioMessageSid: result.messageSid || null,
        errorReason: result.error ?? null,
      },
    });
  }
  if (result.status !== "accepted") {
    logger.warn("prospect.image_send_failed", { label: input.label, error: result.error });
    return false;
  }
  return true;
}
