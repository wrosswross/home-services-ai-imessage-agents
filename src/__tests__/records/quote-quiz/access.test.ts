// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ profile: vi.fn(), attribution: vi.fn(), forms: vi.fn() }));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: m.profile },
    signupAttribution: { findUnique: m.attribution },
    captureForm: { findMany: m.forms },
  },
}));
vi.mock("@/records/lib/posthog/track", () => ({ trackServerEvent: vi.fn() }));

import { quoteQuizAccess } from "@/records/lib/quote-quiz/server";

describe("quoteQuizAccess", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_BETA_MODE", "false");
    m.attribution.mockResolvedValue(null);
    m.forms.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is free for anyone who signed up from a quiz ad, on any plan", async () => {
    m.profile.mockResolvedValue({ tier: "FREE", planSource: null });
    m.attribution.mockResolvedValue({ magnet: "quote-quiz" });
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: true, via: "ad_signup" });
  });

  it("comes with Lite, Pro, and beta accounts", async () => {
    m.profile.mockResolvedValue({ tier: "GROWTH", planSource: "stripe" });
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: true, via: "plan" });
    m.profile.mockResolvedValue({ tier: "FREE", planSource: "beta" });
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: true, via: "plan" });
  });

  it("is free for a text signup that came from an ad keyword (WASH), like the web ad", async () => {
    m.profile.mockResolvedValue({ tier: "FREE", planSource: null });
    m.attribution.mockResolvedValue({ magnet: null, channel: "text", adKeyword: "WASH" });
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: true, via: "ad_signup" });
    // Texting JOIN (no ad) is like the plain web signup: no free quiz.
    m.attribution.mockResolvedValue({ magnet: null, channel: "text", adKeyword: null });
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: false, via: null });
  });

  it("isn't on the Free plan without the ad", async () => {
    m.profile.mockResolvedValue({ tier: "FREE", planSource: null });
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: false, via: null });
  });

  it("stays editable on Free for an owner who already has a quiz (claimed from the homepage)", async () => {
    m.profile.mockResolvedValue({ id: "p1", tier: "FREE", planSource: null });
    m.forms.mockResolvedValue([
      { id: "f1", status: "published", testMode: false, draftSnapshot: { quiz: { trade: "pressure-washing" } }, updatedAt: new Date() },
    ]);
    await expect(quoteQuizAccess("u1")).resolves.toEqual({ allowed: true, via: "owned" });
  });
});
