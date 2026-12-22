// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/resend", () => ({
  getResendClient: vi.fn(),
  RESEND_FROM_DEFAULT: "Village <noreply@village.example.com>",
}));

import { buildExpiringLinkEmail, buildStoppedLinkEmail } from "@/records/lib/meta/connect/email";

const DASH = /[–—]/;

describe("connector emails (never a text)", () => {
  it("says what stopped, why, and gives the new link", () => {
    const email = buildStoppedLinkEmail({
      recipientName: "Sam Ortiz",
      businessName: "Ridgeline Lawn & Wash",
      reason: "signed_out",
      url: "https://village.example.com/c/K2m9",
      expiresAt: new Date("2026-12-21T17:00:00Z"),
      timeZone: "America/New_York",
    });
    expect(email.subject).toBe("Leads from Ridgeline Lawn & Wash's Meta lead ads stopped");
    expect(email.text).toContain("Hi Sam,");
    expect(email.text).toContain("stopped working because Facebook signed it out");
    expect(email.text).toContain("https://village.example.com/c/K2m9");
    expect(email.html).toContain("Ridgeline Lawn &amp; Wash");
    expect(DASH.test(email.text + email.subject)).toBe(false);
  });

  it("names the Leads access setting when that is what's off", () => {
    const email = buildStoppedLinkEmail({
      recipientName: null,
      businessName: "Ridgeline",
      reason: "leads_access_blocked",
      url: "https://village.example.com/c/x",
      expiresAt: new Date("2026-12-21T17:00:00Z"),
      timeZone: "America/New_York",
    });
    expect(email.text).toContain("Hi,");
    expect(email.text).toContain("Integrations, Leads access");
  });

  it("warns seven days ahead with the day leads would stop", () => {
    const email = buildExpiringLinkEmail({
      recipientName: "Sam",
      businessName: "Ridgeline",
      endsAt: new Date("2026-12-06T15:00:00Z"),
      url: "https://village.example.com/c/y",
      expiresAt: new Date("2026-12-06T15:00:00Z"),
      timeZone: "America/New_York",
    });
    expect(email.subject).toMatch(/^Reconnect Ridgeline's Meta lead ads by /);
    expect(email.text).toContain("every 90 days");
    expect(email.text).toContain("https://village.example.com/c/y");
    expect(DASH.test(email.text + email.subject)).toBe(false);
  });
});
