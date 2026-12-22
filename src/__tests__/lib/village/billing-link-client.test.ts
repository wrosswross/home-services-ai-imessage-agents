import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { COMMS_INTERNAL_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/owner-base-url", () => ({ villageOwnerBaseUrl: () => "https://v.test" }));

import { requestBillingLink } from "@/lib/village/billing-link-client";

afterEach(() => vi.unstubAllGlobals());

describe("requestBillingLink", () => {
  it("signs the body and reads a link", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        available: true,
        url: "https://village.example.com/billing/abc",
        expiresAt: "2026-11-14T21:00:00Z",
        currentPlan: "Free",
        litePriceCents: 2999,
        proPriceCents: 4999,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const out = await requestBillingLink({ providerProfileId: "p1", action: "lite" });
    expect(out).toMatchObject({ ok: true, available: true, url: "https://village.example.com/billing/abc" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://v.test/api/internal/comms/billing-links");
    expect(init.body).toBe(JSON.stringify({ providerProfileId: "p1", action: "lite" }));
    expect(Object.keys(init.headers as Record<string, string>).length).toBeGreaterThan(1);
  });

  it("returns an error, not a throw, when Village is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect(await requestBillingLink({ providerProfileId: "p1", action: "pro" })).toEqual({
      ok: false,
      error: "Village is not answering right now",
    });
  });
});
