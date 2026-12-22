import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    send: vi.fn(),
    sendAttachments: vi.fn(),
    sendContactCard: vi.fn(),
  },
}));

vi.mock("@/lib/env", () => ({
  env: { APP_URL: "https://village-comms.example.com" },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/first-session/state", () => ({
  getColdProviderPitch: vi.fn(),
  writeColdProviderPitch: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { message: { create: vi.fn() } },
}));

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import {
  FIRST_SESSION_CONTACT_CARD_NOTE,
  FIRST_SESSION_PROVIDER_PITCH_INTRO,
} from "@/lib/first-session/copy";
import { sendColdProviderPitch } from "@/lib/first-session/send-provider-pitch";
import {
  getColdProviderPitch,
  writeColdProviderPitch,
} from "@/lib/first-session/state";
import { prisma } from "@/lib/prisma";

const input = {
  conversationId: "house-conv-1",
  fromPhoneE164: "+14041000005",
  toPhoneE164: "+15555550100",
  supportsImessage: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getColdProviderPitch).mockResolvedValue({});
  vi.mocked(prisma.message.create).mockResolvedValue({} as never);
  vi.mocked(blooioAdapter.send).mockResolvedValue({ messageSid: "intro-1", status: "accepted" });
  vi.mocked(blooioAdapter.sendAttachments).mockResolvedValue({
    messageSid: "carousel-1",
    messageIds: ["carousel-1"],
    status: "accepted",
  });
  vi.mocked(blooioAdapter.sendContactCard).mockResolvedValue({
    messageSid: "card-1",
    status: "accepted",
  });
});

describe("sendColdProviderPitch", () => {
  it("sends intro, then carousel, then contact card on iMessage", async () => {
    await sendColdProviderPitch(input);

    expect(blooioAdapter.send).toHaveBeenCalledWith(
      expect.objectContaining({ body: FIRST_SESSION_PROVIDER_PITCH_INTRO }),
    );
    expect(blooioAdapter.sendAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentUrls: expect.arrayContaining([
          "https://village-comms.example.com/onboarding/imessage/en/01-welcome.png",
        ]),
      }),
    );
    expect(blooioAdapter.sendContactCard).toHaveBeenCalledWith(
      expect.objectContaining({ noteText: FIRST_SESSION_CONTACT_CARD_NOTE }),
    );
    const order = [
      vi.mocked(blooioAdapter.send).mock.invocationCallOrder[0]!,
      vi.mocked(blooioAdapter.sendAttachments).mock.invocationCallOrder[0]!,
      vi.mocked(blooioAdapter.sendContactCard).mock.invocationCallOrder[0]!,
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(writeColdProviderPitch).toHaveBeenCalledWith(
      "house-conv-1",
      expect.objectContaining({
        carouselMessageSid: "carousel-1",
        carouselMessageIds: ["carousel-1"],
      }),
    );
    expect(writeColdProviderPitch).toHaveBeenCalledWith("house-conv-1", {
      contactCardSentAt: expect.any(String),
    });
  });

  it("sends a trade intro in place of the generic one when given", async () => {
    const intro = "Nice, a fellow pressure washer. Swipe through:";
    await sendColdProviderPitch({ ...input, intro });

    expect(blooioAdapter.send).toHaveBeenCalledWith(expect.objectContaining({ body: intro }));
    expect(prisma.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ body: intro }),
    });
  });

  it("sends only the contact card over SMS", async () => {
    await sendColdProviderPitch({ ...input, supportsImessage: false });

    expect(blooioAdapter.send).not.toHaveBeenCalled();
    expect(blooioAdapter.sendAttachments).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).toHaveBeenCalledTimes(1);
  });

  it("does not resend pieces already marked sent", async () => {
    vi.mocked(getColdProviderPitch).mockResolvedValue({
      carouselSentAt: "2026-10-02T15:00:00.000Z",
      contactCardSentAt: "2026-10-02T15:00:01.000Z",
    });

    await sendColdProviderPitch(input);

    expect(blooioAdapter.send).not.toHaveBeenCalled();
    expect(blooioAdapter.sendAttachments).not.toHaveBeenCalled();
    expect(blooioAdapter.sendContactCard).not.toHaveBeenCalled();
  });
});
