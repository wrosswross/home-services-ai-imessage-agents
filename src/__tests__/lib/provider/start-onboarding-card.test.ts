import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { APP_URL: "https://village-comms.example.com" },
}));

vi.mock("@/agents/provider/run", () => ({
  runProviderAgent: vi.fn(),
}));

vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendSmsPreferLinkPreview: vi.fn(),
}));

vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboundReaction: { create: vi.fn(), updateMany: vi.fn() },
    providerPreferences: { findFirst: vi.fn(), update: vi.fn() },
    message: { create: vi.fn() },
    conversation: { update: vi.fn() },
  },
}));

vi.mock("@/agents/prospect/run", () => ({
  runProspectAgent: vi.fn(),
}));

vi.mock("@/lib/prospect/draft", () => ({
  getOrCreateSignupDraft: vi.fn(),
}));

vi.mock("@/lib/first-session/state", () => ({
  findColdProviderPitchByMessageId: vi.fn(),
  writeColdProviderPitch: vi.fn(),
}));

vi.mock("@/lib/resolver", () => ({
  resolveContext: vi.fn(),
}));

import { runProspectAgent } from "@/agents/prospect/run";
import { runProviderAgent } from "@/agents/provider/run";
import { getOrCreateSignupDraft } from "@/lib/prospect/draft";
import { blooioSendSmsPreferLinkPreview } from "@/lib/delivery/sms-link-preview";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import {
  findColdProviderPitchByMessageId,
  writeColdProviderPitch,
} from "@/lib/first-session/state";
import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { startOnboardingCardPath } from "@/lib/provider/start-onboarding-card";

const ctx = {
  conversationId: "conversation-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
  participants: [],
  scopedToProviderProfileId: null,
};

const carouselPrefs = {
  tenantId: "tenant-1",
  preferredLanguage: "en",
  onboardingCardChoice: null,
  onboardingCarouselMessageSid: "carousel-1",
  onboardingCarouselMessageIds: ["carousel-1"],
};

function like(partIndex: number, messageId = "carousel-1") {
  return {
    messageId,
    sender: "+15555550100",
    to: "+14041000005",
    reaction: "+like",
    action: "add" as const,
    partIndex,
    attachmentIndex: partIndex,
    direction: "inbound",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.inboundReaction.create).mockResolvedValue({} as never);
  vi.mocked(prisma.inboundReaction.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue(carouselPrefs as never);
  vi.mocked(prisma.providerPreferences.update).mockResolvedValue({} as never);
  vi.mocked(prisma.message.create).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(getSmsSenderAddress).mockResolvedValue("+14041000005");
  vi.mocked(findColdProviderPitchByMessageId).mockResolvedValue(null);
  vi.mocked(resolveContext).mockResolvedValue(ctx);
  vi.mocked(runProviderAgent).mockResolvedValue({
    text: "Who is the customer?",
    toolCalls: [],
  });
  vi.mocked(blooioSendSmsPreferLinkPreview).mockResolvedValue({
    messageSid: "reply-1",
    status: "accepted",
  });
});

describe("startOnboardingCardPath", () => {
  it("starts the quote path from a like on the first card", async () => {
    const result = await startOnboardingCardPath(like(0));

    expect(result).toEqual({
      status: "started",
      cardId: "quote_customer",
      messageSid: "reply-1",
    });
    expect(runProviderAgent).toHaveBeenCalledWith(
      ctx,
      expect.stringContaining("quoting a customer"),
    );
    expect(blooioSendSmsPreferLinkPreview).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      body: "Who is the customer?",
      idempotencyKey: "onboarding-card:tenant-1:quote_customer",
    });
    expect(prisma.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        direction: "outbound",
        body: "Who is the customer?",
      }),
    });
    expect(prisma.providerPreferences.update).toHaveBeenCalledWith({
      where: { tenantId: "tenant-1" },
      data: { onboardingCardChoice: "quote_customer" },
    });
  });

  it("does not run the same card twice", async () => {
    vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue({
      ...carouselPrefs,
      onboardingCardChoice: "quote_customer",
    } as never);

    const result = await startOnboardingCardPath(like(0));

    expect(result).toEqual({ status: "duplicate" });
    expect(runProviderAgent).not.toHaveBeenCalled();
  });

  it("starts a later card when they like a different one", async () => {
    vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue({
      ...carouselPrefs,
      onboardingCardChoice: "quote_customer",
    } as never);

    const result = await startOnboardingCardPath(like(2));

    expect(result).toMatchObject({ status: "started", cardId: "booking_page" });
    expect(runProviderAgent).toHaveBeenCalledWith(
      ctx,
      expect.stringContaining("booking page"),
    );
  });

  it("uses the bubble list when Blooio did not group the images", async () => {
    vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue({
      ...carouselPrefs,
      onboardingCarouselMessageSid: "bubble-0",
      onboardingCarouselMessageIds: [
        "bubble-0",
        "bubble-1",
        "bubble-2",
        "bubble-3",
        "bubble-4",
      ],
    } as never);

    const result = await startOnboardingCardPath(like(0, "bubble-3"));

    expect(result).toMatchObject({ status: "started", cardId: "tour" });
  });

  it("stores a heart and does not start a path", async () => {
    const result = await startOnboardingCardPath({
      ...like(1),
      reaction: "+love",
    });

    expect(result).toEqual({ status: "ignored", reason: "not_thumbs_up" });
    expect(prisma.inboundReaction.create).toHaveBeenCalled();
    expect(runProviderAgent).not.toHaveBeenCalled();
  });

  it("ignores a like on some other message", async () => {
    vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue(null);

    const result = await startOnboardingCardPath(like(0, "clock-prompt"));

    expect(result).toEqual({
      status: "ignored",
      reason: "not_onboarding_carousel",
    });
    expect(runProviderAgent).not.toHaveBeenCalled();
  });

  it("starts the prospect agent on a like on a cold (pre-signup) carousel card", async () => {
    vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue(null);
    vi.mocked(findColdProviderPitchByMessageId).mockResolvedValue({
      conversationId: "house-conv-1",
      pitch: { carouselMessageSid: "cold-carousel", carouselMessageIds: ["cold-carousel"] },
    });
    vi.mocked(resolveContext).mockResolvedValue({
      ...ctx,
      conversationId: "house-conv-1",
      mode: "homeowner_dm",
      role: "homeowner",
    } as never);
    vi.mocked(getOrCreateSignupDraft).mockResolvedValue({ id: "draft-1" } as never);
    vi.mocked(runProspectAgent).mockResolvedValue({
      text: "Let's quote it. What's your business called?",
      toolCalls: [],
    });

    const result = await startOnboardingCardPath(like(1, "cold-carousel"));

    expect(result).toEqual({ status: "started", cardId: "quote_job", messageSid: "reply-1" });
    expect(runProviderAgent).not.toHaveBeenCalled();
    expect(runProspectAgent).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "house-conv-1" }),
      expect.stringContaining("sample quote"),
      "draft-1",
    );
    expect(blooioSendSmsPreferLinkPreview).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      body: "Let's quote it. What's your business called?",
      idempotencyKey: "cold-onboarding-card:house-conv-1:quote_job",
    });
    expect(writeColdProviderPitch).toHaveBeenCalledWith("house-conv-1", {
      cardChoice: "quote_job",
    });
  });

  it("does not answer the same cold card twice", async () => {
    vi.mocked(prisma.providerPreferences.findFirst).mockResolvedValue(null);
    vi.mocked(findColdProviderPitchByMessageId).mockResolvedValue({
      conversationId: "house-conv-1",
      pitch: {
        carouselMessageSid: "cold-carousel",
        carouselMessageIds: ["cold-carousel"],
        cardChoice: "quote_job",
      },
    });

    const result = await startOnboardingCardPath(like(1, "cold-carousel"));

    expect(result).toEqual({ status: "duplicate" });
    expect(blooioSendSmsPreferLinkPreview).not.toHaveBeenCalled();
  });
});

describe("cold carousel card set", () => {
  it("maps a like on the 3rd and 5th cold cards to route and reviews", async () => {
    const { coldOnboardingCardAt, coldOnboardingCarouselImageUrls, COLD_ONBOARDING_CARDS } =
      await import("@/lib/provider/onboarding-carousel");
    expect(COLD_ONBOARDING_CARDS).toHaveLength(6);
    expect(coldOnboardingCardAt(2)?.id).toBe("plan_route");
    expect(coldOnboardingCardAt(3)?.id).toBe("bring_customers");
    expect(coldOnboardingCardAt(4)?.id).toBe("grow_reviews");
    expect(coldOnboardingCardAt(5)?.id).toBe("free_text");
    expect(coldOnboardingCarouselImageUrls("https://comms.example.com")).toEqual([
      "https://comms.example.com/onboarding/imessage/en/01-welcome.png",
      "https://comms.example.com/onboarding/imessage/en/02-quote.png",
      "https://comms.example.com/onboarding/imessage/en/03-route.png",
      "https://comms.example.com/onboarding/imessage/en/04-customers.png",
      "https://comms.example.com/onboarding/imessage/en/05-reviews.png",
      "https://comms.example.com/onboarding/imessage/en/05-text.png",
    ]);
  });
});
