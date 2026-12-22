import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendMessage = vi.hoisted(() => vi.fn());
const mockSendAttachments = vi.hoisted(() => vi.fn());
const mockSendContactCard = vi.hoisted(() => vi.fn());
const mockGate = vi.hoisted(() => vi.fn());
const mockStageContactCard = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "test", BLOOIO_DEV_SINK: "0" },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/suppression/sms", () => ({
  gateOutboundSmsSend: mockGate,
}));

vi.mock("@/lib/channels/blooio/client", () => ({
  blooioSendMessage: mockSendMessage,
  blooioSendAttachments: mockSendAttachments,
  blooioSendContactCard: mockSendContactCard,
}));

vi.mock("@/lib/channels/blooio/stage-contact-card", () => ({
  stageBlooioContactCard: mockStageContactCard,
}));

vi.mock("@/lib/channels/blooio/dev-sink", () => ({
  devBlooioSink: {
    send: vi.fn(),
    sendMedia: vi.fn(),
    sendAttachments: vi.fn(),
    sendContactCard: vi.fn(),
    drain: () => [],
  },
}));

import { blooioAdapter } from "@/lib/channels/blooio/adapter";

describe("blooioAdapter suppression chokepoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGate.mockResolvedValue({ allowed: true });
    mockSendMessage.mockResolvedValue({
      messageSid: "SM-1",
      status: "accepted",
    });
    mockSendAttachments.mockResolvedValue({
      messageSid: "SM-att",
      status: "accepted",
    });
    mockSendContactCard.mockResolvedValue({
      messageSid: "SM-card",
      status: "accepted",
    });
    mockStageContactCard.mockResolvedValue(undefined);
  });

  it("send blocks when gate denies and does not hit the wire", async () => {
    mockGate.mockResolvedValue({ allowed: false, reason: "sms_suppressed" });

    const result = await blooioAdapter.send({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: "hi",
    });

    expect(result).toEqual({
      messageSid: "",
      status: "failed",
      error: "sms_suppressed",
    });
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(mockStageContactCard).not.toHaveBeenCalled();
  });

  it("stages the name and photo before the message goes out", async () => {
    await blooioAdapter.send({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: "hi",
    });

    expect(mockStageContactCard).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      chatId: "+14045550100",
    });
    expect(mockStageContactCard.mock.invocationCallOrder[0]).toBeLessThan(
      mockSendMessage.mock.invocationCallOrder[0]!,
    );
  });

  it("send allows bypassSuppression through to the wire", async () => {
    mockGate.mockResolvedValue({ allowed: true });

    await blooioAdapter.send({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: "You've been unsubscribed",
      bypassSuppression: true,
    });

    expect(mockGate).toHaveBeenCalledWith({
      recipient: "+14045550100",
      bypassSuppression: true,
    });
    expect(mockSendMessage).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: "You've been unsubscribed",
    });
  });

  it("all media and contact-card paths also enforce the gate", async () => {
    mockGate.mockResolvedValue({
      allowed: false,
      reason: "sms_suppressed: group_silenced",
    });

    const media = await blooioAdapter.sendMedia({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "grp-abc",
      cardImageUrls: ["https://example.com/a.jpg"],
      trailingText: "photo",
    });
    const att = await blooioAdapter.sendAttachments({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "grp-abc",
      attachmentUrls: ["https://example.com/a.pdf"],
      text: "quote",
    });
    const card = await blooioAdapter.sendContactCard({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      noteText: "Save this contact.",
      vcardUrl: "https://example.com/Village.vcf",
    });

    expect(media.error).toBe("sms_suppressed: group_silenced");
    expect(att.error).toBe("sms_suppressed: group_silenced");
    expect(card.error).toBe("sms_suppressed: group_silenced");
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockSendContactCard).not.toHaveBeenCalled();
  });
});
