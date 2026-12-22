// Runtime-swappable Blooio adapter.
// When BLOOIO_DEV_SINK=1 in non-production, outbound goes to the in-memory
// dev sink instead of the real Blooio API so development never burns credits.
//
// ─── SMS suppression chokepoint ────────────────────────────────────
// Every outbound SMS/MMS that Village initiates must pass through send /
// sendMedia / sendAttachments below. The gate:
//   • phone E.164 → isSmsSuppressed(phone)
//   • Blooio group chatId → isGroupSmsSilenced(chatId) (customer actors only)
//   • unrecognized recipient shape → fail closed
//
// Exemption: pass `bypassSuppression: true` ONLY for TCPA opt-out / opt-in
// compliance confirmation sends in process-inbound (the 1:1 replies that
// acknowledge STOP / START). No other caller should set this flag.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { gateOutboundSmsSend } from "@/lib/suppression/sms";
import {
  blooioSendAttachments,
  blooioSendContactCard,
  blooioSendMessage,
  type BlooioSendAttachmentsInput,
  type BlooioSendCardCarouselInput,
  type BlooioSendContactCardInput,
  type BlooioSendMessageInput,
  type BlooioSendMessageResult,
} from "./client";
import { devBlooioSink } from "./dev-sink";
import { stageBlooioContactCard } from "./stage-contact-card";

export type BlooioAdapterSendInput = BlooioSendMessageInput & {
  /** TCPA opt-out / opt-in confirmations only. See file header. */
  bypassSuppression?: boolean;
  /** Admin override of the unclaimed-owner hold only (see gateOutboundSmsSend). */
  allowUnclaimedOwner?: boolean;
};

export type BlooioAdapterSendMediaInput = BlooioSendCardCarouselInput & {
  bypassSuppression?: boolean;
};

export type BlooioAdapterSendAttachmentsInput = BlooioSendAttachmentsInput & {
  bypassSuppression?: boolean;
};

export type BlooioAdapterSendContactCardInput = BlooioSendContactCardInput & {
  bypassSuppression?: boolean;
  allowUnclaimedOwner?: boolean;
};

/**
 * Media path for provider notify (customer photos, etc.).
 * Uses Blooio `attachments` so images actually deliver over SMS/MMS ,
 * not parts[{url}] card previews.
 */
async function blooioSendMedia(
  input: BlooioSendCardCarouselInput,
): Promise<BlooioSendMessageResult> {
  return blooioSendAttachments({
    fromPhoneE164: input.fromPhoneE164,
    toPhoneE164: input.toPhoneE164,
    attachmentUrls: input.cardImageUrls,
    text: input.trailingText,
  });
}

type RawTransport = {
  send: (input: BlooioSendMessageInput) => Promise<BlooioSendMessageResult>;
  sendMedia: (input: BlooioSendCardCarouselInput) => Promise<BlooioSendMessageResult>;
  sendAttachments: (
    input: BlooioSendAttachmentsInput,
  ) => Promise<BlooioSendMessageResult>;
  sendContactCard: (
    input: BlooioSendContactCardInput,
  ) => Promise<BlooioSendMessageResult>;
  drain: () => unknown[];
};

const rawTransport: RawTransport =
  env.NODE_ENV !== "production" && env.BLOOIO_DEV_SINK === "1"
    ? {
        send: devBlooioSink.send,
        sendMedia: devBlooioSink.sendMedia,
        sendAttachments: devBlooioSink.sendAttachments,
        sendContactCard: devBlooioSink.sendContactCard,
        drain: () => devBlooioSink.drain(),
      }
    : {
        send: blooioSendMessage,
        sendMedia: blooioSendMedia,
        sendAttachments: blooioSendAttachments,
        sendContactCard: blooioSendContactCard,
        drain: () => [],
      };

async function enforceSuppression(
  recipient: string,
  bypassSuppression: boolean | undefined,
  allowUnclaimedOwner?: boolean,
): Promise<BlooioSendMessageResult | null> {
  const gate = await gateOutboundSmsSend({
    recipient,
    bypassSuppression,
    ...(allowUnclaimedOwner ? { allowUnclaimedOwner: true } : {}),
  });
  if (gate.allowed) return null;
  logger.info("blooio_adapter.sms_suppressed", {
    recipient,
    reason: gate.reason,
  });
  return { messageSid: "", status: "failed", error: gate.reason };
}

/** Logo on the thread. Never blocks the message that follows. */
async function stageNameAndPhoto(fromPhoneE164: string, chatId: string): Promise<void> {
  try {
    await stageBlooioContactCard({ fromPhoneE164, chatId });
  } catch (err) {
    logger.warn("blooio_adapter.contact_card_stage_error", {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export const blooioAdapter = {
  async send(input: BlooioAdapterSendInput): Promise<BlooioSendMessageResult> {
    const blocked = await enforceSuppression(
      input.toPhoneE164,
      input.bypassSuppression,
      input.allowUnclaimedOwner,
    );
    if (blocked) return blocked;
    const {
      bypassSuppression: _bypass,
      allowUnclaimedOwner: _allowUnclaimed,
      ...wire
    } = input;
    await stageNameAndPhoto(wire.fromPhoneE164, wire.toPhoneE164);
    return rawTransport.send(wire);
  },

  async sendMedia(
    input: BlooioAdapterSendMediaInput,
  ): Promise<BlooioSendMessageResult> {
    const blocked = await enforceSuppression(
      input.toPhoneE164,
      input.bypassSuppression,
    );
    if (blocked) return blocked;
    const { bypassSuppression: _bypass, ...wire } = input;
    await stageNameAndPhoto(wire.fromPhoneE164, wire.toPhoneE164);
    return rawTransport.sendMedia(wire);
  },

  async sendAttachments(
    input: BlooioAdapterSendAttachmentsInput,
  ): Promise<BlooioSendMessageResult> {
    const blocked = await enforceSuppression(
      input.toPhoneE164,
      input.bypassSuppression,
    );
    if (blocked) return blocked;
    const { bypassSuppression: _bypass, ...wire } = input;
    await stageNameAndPhoto(wire.fromPhoneE164, wire.toPhoneE164);
    return rawTransport.sendAttachments(wire);
  },

  async sendContactCard(
    input: BlooioAdapterSendContactCardInput,
  ): Promise<BlooioSendMessageResult> {
    const blocked = await enforceSuppression(
      input.toPhoneE164,
      input.bypassSuppression,
      input.allowUnclaimedOwner,
    );
    if (blocked) return blocked;
    const {
      bypassSuppression: _bypass,
      allowUnclaimedOwner: _allowUnclaimed,
      ...wire
    } = input;
    await stageNameAndPhoto(wire.fromPhoneE164, wire.toPhoneE164);
    return rawTransport.sendContactCard(wire);
  },

  drain: () => rawTransport.drain(),
};
