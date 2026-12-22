// In-memory dev sink for outbound SMS.
// Used in Real mode in the simulator so development doesn't send actual texts.
// The sink accumulates sends; call drain() to read and clear them.

import type {
  BlooioSendAttachmentsInput,
  BlooioSendCardCarouselInput,
  BlooioSendContactCardInput,
  BlooioSendMessageInput,
  BlooioSendMessageResult,
} from "./client";

type SunkMessage = {
  from: string;
  to: string;
  body: string;
  mediaImageUrls?: string[];
  contactCardUrl?: string;
  sentAt: Date;
};

const sink: SunkMessage[] = [];

export const devBlooioSink = {
  send: async (input: BlooioSendMessageInput): Promise<BlooioSendMessageResult> => {
    sink.push({
      from: input.fromPhoneE164,
      to: input.toPhoneE164,
      body: Array.isArray(input.body) ? input.body.join("\n\n") : input.body,
      sentAt: new Date(),
    });
    return {
      messageSid: "dev-" + Math.random().toString(36).slice(2),
      status: "accepted",
    };
  },

  sendMedia: async (
    input: BlooioSendCardCarouselInput,
  ): Promise<BlooioSendMessageResult> => {
    sink.push({
      from: input.fromPhoneE164,
      to: input.toPhoneE164,
      body: input.trailingText ?? "",
      mediaImageUrls: input.cardImageUrls,
      sentAt: new Date(),
    });
    return {
      messageSid: "dev-" + Math.random().toString(36).slice(2),
      status: "accepted",
    };
  },

  sendAttachments: async (
    input: BlooioSendAttachmentsInput,
  ): Promise<BlooioSendMessageResult> => {
    sink.push({
      from: input.fromPhoneE164,
      to: input.toPhoneE164,
      body: input.text ?? "",
      mediaImageUrls: input.attachmentUrls,
      sentAt: new Date(),
    });
    return {
      messageSid: "dev-" + Math.random().toString(36).slice(2),
      status: "accepted",
    };
  },

  sendContactCard: async (
    input: BlooioSendContactCardInput,
  ): Promise<BlooioSendMessageResult> => {
    sink.push({
      from: input.fromPhoneE164,
      to: input.toPhoneE164,
      body: input.noteText,
      contactCardUrl: input.vcardUrl,
      sentAt: new Date(),
    });
    return {
      messageSid: "dev-" + Math.random().toString(36).slice(2),
      status: "accepted",
    };
  },

  // Returns and clears all pending messages; useful for tests and the simulator.
  drain: (): SunkMessage[] => sink.splice(0, sink.length),
};
