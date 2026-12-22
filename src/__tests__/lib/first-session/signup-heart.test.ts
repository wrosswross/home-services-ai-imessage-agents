import { beforeEach, describe, expect, it, vi } from "vitest";

const mockSendTapback = vi.hoisted(() => vi.fn());

vi.mock("@/lib/presence/tapback", () => ({ sendTapback: mockSendTapback }));

import { sendSignupHeart } from "@/lib/first-session/signup-heart";

const TARGET = {
  conversationId: "conv-1",
  fromPhoneE164: "+14041000005",
  chatId: "+14041000003",
  inboundMessageSid: "msg-join",
  protocol: "imessage",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSendTapback.mockResolvedValue({ sent: true });
});

describe("sendSignupHeart", () => {
  it("hearts a JOIN text, skipping the rate policy", async () => {
    await sendSignupHeart({ action: "script", text: "Welcome", heart: true }, TARGET);
    expect(mockSendTapback).toHaveBeenCalledWith({
      conversationId: "conv-1",
      fromPhoneE164: "+14041000005",
      chatId: "+14041000003",
      inboundMessageSid: "msg-join",
      reaction: "love",
    });
  });

  it("hearts an ad keyword pitch on iMessage", async () => {
    await sendSignupHeart(
      { action: "provider_pitch", supportsImessage: true, text: "cta", heart: true },
      { ...TARGET, protocol: null },
    );
    expect(mockSendTapback).toHaveBeenCalledOnce();
  });

  it("does nothing without the heart flag, on SMS, or for other actions", async () => {
    await sendSignupHeart({ action: "script", text: "Which are you?" }, TARGET);
    await sendSignupHeart({ action: "script", text: "Welcome", heart: true }, {
      ...TARGET,
      protocol: "sms",
    });
    await sendSignupHeart(
      { action: "provider_pitch", supportsImessage: false, text: "cta", heart: true },
      { ...TARGET, protocol: null },
    );
    await sendSignupHeart({ action: "homeowner", leftover: "hi" }, TARGET);
    await sendSignupHeart({ action: "skip" }, TARGET);
    expect(mockSendTapback).not.toHaveBeenCalled();
  });
});
