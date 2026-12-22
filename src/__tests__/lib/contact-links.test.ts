import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    CONTACT_TOKEN_SECRET:
      "test-secret-that-is-at-least-32-characters-long-for-hmac",
    BLOOIO_DEFAULT_NUMBER: "+14041000005",
  },
}));

import { buildProviderContactLinks } from "@/lib/contact-links";
import { verifyContactToken } from "@/lib/contact-token";

describe("contact-links", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-24T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("builds SMS deeplink with token and email directly to provider inbox", () => {
    const providerId = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
    const links = buildProviderContactLinks({
      providerProfileId: providerId,
      businessName: "Mike's Plumbing",
      villageSmsPhone: "+14041000005",
      providerEmail: "mikes-plumbing@mail.village.example.com",
    });

    expect(links.smsBody.startsWith("VILLAGE-")).toBe(true);
    expect(links.sms.uri).toContain("sms:+14041000005");
    expect(links.sms.uri).toContain(encodeURIComponent(links.smsBody));
    expect(links.email?.uri).toContain(
      "mailto:mikes-plumbing@mail.village.example.com",
    );
    expect(links.email?.body).not.toContain("VILLAGE-");
    expect(verifyContactToken(links.token)).toBe(providerId);
  });
});
