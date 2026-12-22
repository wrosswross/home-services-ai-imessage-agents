import { beforeEach, describe, expect, it, vi } from "vitest";

const ctxMock = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const request = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({ requireCtx: () => ctxMock.current }));
vi.mock("@/lib/village/billing-link-client", () => ({
  BILLING_LINK_ACTIONS: ["lite", "pro", "update_card", "usage_overage"],
  requestBillingLink: (...a: unknown[]) => request(...a),
}));

import { getBillingLink } from "@/lib/tools/provider/get-billing-link";

type Handler = { handler: (input: unknown, opts: unknown) => Promise<string> };
const run = (input: unknown) => (getBillingLink as unknown as Handler).handler(input, {});

const OWNER = { tenantId: "tenant-A", mode: "provider_dm", role: "provider" };

beforeEach(() => {
  vi.clearAllMocks();
  ctxMock.current = OWNER;
});

describe("get_billing_link", () => {
  it("asks Village for the resolved owner's link and gives the price", async () => {
    request.mockResolvedValue({
      ok: true,
      available: true,
      url: "https://village.example.com/billing/abc",
      expiresAt: "2026-11-14T21:00:00Z",
      currentPlan: "Free",
      litePriceCents: 7900,
      proPriceCents: 14900,
    });
    const out = await run({ action: "lite" });
    expect(request).toHaveBeenCalledWith({ providerProfileId: "tenant-A", action: "lite" });
    expect(out).toContain("https://village.example.com/billing/abc");
    expect(out).toContain("Lite is $79/mo.");
    expect(out).toContain("Current plan: Free");
  });

  it("never runs outside the owner's own thread", async () => {
    for (const ctx of [
      { ...OWNER, mode: "customer_group" },
      { ...OWNER, mode: "crew_dm", role: "crew" },
      { ...OWNER, mode: "team_group" },
      { ...OWNER, role: "customer" },
    ]) {
      ctxMock.current = ctx;
      expect(await run({ action: "lite" })).toMatch(/^FAILED/);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("passes on Village's reason instead of a link", async () => {
    request.mockResolvedValue({
      ok: true,
      available: false,
      currentPlan: "Lite",
      reason: "They are already on Lite.",
    });
    const out = await run({ action: "lite" });
    expect(out).toContain("NO LINK");
    expect(out).toContain("already on Lite");
    expect(out).not.toContain("http");
  });

  it("says card links work once", async () => {
    request.mockResolvedValue({
      ok: true,
      available: true,
      url: "https://village.example.com/billing/xyz",
      expiresAt: "",
      currentPlan: "Lite",
      litePriceCents: 7900,
      proPriceCents: 14900,
    });
    expect(await run({ action: "update_card" })).toContain("works for 24 hours, once");
  });
});
