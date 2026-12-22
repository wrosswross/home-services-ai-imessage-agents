import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { APP_URL: "https://village-comms.example.com" },
}));

import {
  isOnboardingThumbsUp,
  onboardingCardAt,
  onboardingCardIndex,
  onboardingCarouselImageUrls,
  ONBOARDING_CARDS,
} from "@/lib/provider/onboarding-carousel";

const APP = "https://village-comms.example.com";

describe("onboarding carousel cards", () => {
  it("keeps the five cards in swipe order", () => {
    expect(ONBOARDING_CARDS.map((card) => card.id)).toEqual([
      "quote_customer",
      "quote_job",
      "booking_page",
      "tour",
      "free_text",
    ]);
  });

  it("serves English art unless the provider prefers Spanish", () => {
    expect(onboardingCarouselImageUrls(null, APP)).toEqual([
      `${APP}/onboarding/imessage/en/01-welcome.png`,
      `${APP}/onboarding/imessage/en/02-quote.png`,
      `${APP}/onboarding/imessage/en/03-booking.png`,
      `${APP}/onboarding/imessage/en/04-tour.png`,
      `${APP}/onboarding/imessage/en/05-text.png`,
    ]);
    expect(onboardingCarouselImageUrls("es", APP)[0]).toBe(
      `${APP}/onboarding/imessage/es/01-welcome.png`,
    );
    expect(onboardingCarouselImageUrls("uk", APP)[2]).toBe(
      `${APP}/onboarding/imessage/en/03-booking.png`,
    );
  });

  it("maps a carousel part index and a per-bubble message id to a card", () => {
    expect(
      onboardingCardIndex({
        messageId: "carousel-1",
        carouselMessageSid: "carousel-1",
        carouselMessageIds: ["carousel-1"],
        partIndex: 2,
        attachmentIndex: null,
      }),
    ).toBe(2);
    expect(onboardingCardAt(2)?.id).toBe("booking_page");

    expect(
      onboardingCardIndex({
        messageId: "bubble-3",
        carouselMessageSid: "bubble-0",
        carouselMessageIds: ["bubble-0", "bubble-1", "bubble-2", "bubble-3", "bubble-4"],
        partIndex: 0,
        attachmentIndex: null,
      }),
    ).toBe(3);

    expect(
      onboardingCardIndex({
        messageId: "other",
        carouselMessageSid: "carousel-1",
        carouselMessageIds: ["carousel-1"],
        partIndex: 0,
        attachmentIndex: null,
      }),
    ).toBeNull();
  });

  it("treats like and the thumbs-up emoji as the start tapback", () => {
    expect(isOnboardingThumbsUp("+like")).toBe(true);
    expect(isOnboardingThumbsUp("like")).toBe(true);
    expect(isOnboardingThumbsUp("+👍")).toBe(true);
    expect(isOnboardingThumbsUp("+love")).toBe(false);
    expect(isOnboardingThumbsUp("+laugh")).toBe(false);
  });
});
