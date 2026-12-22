import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { capture, flush, groupIdentify } = vi.hoisted(() => ({
  capture: vi.fn(),
  flush: vi.fn(),
  groupIdentify: vi.fn(),
}));

vi.mock("@/records/lib/posthog/server", () => ({
  getPostHogServer: () => ({ capture, flush, groupIdentify }),
}));

describe("trackServerEvent", () => {
  beforeEach(() => {
    vi.resetModules();
    capture.mockReset();
    flush.mockReset();
    flush.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("no-ops when the PostHog key is missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const { trackServerEvent } = await import("@/records/lib/posthog/track");
    await trackServerEvent({
      distinctId: "u1",
      event: "quote_sent",
      providerProfileId: "p1",
    });
    expect(capture).not.toHaveBeenCalled();
  });

  it("captures with groups and flushes", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    const { trackServerEvent } = await import("@/records/lib/posthog/track");
    await trackServerEvent({
      distinctId: "u1",
      event: "invoice_paid",
      providerProfileId: "p1",
      properties: { total_cents: 5000 },
    });
    expect(capture).toHaveBeenCalledWith({
      distinctId: "u1",
      event: "invoice_paid",
      properties: { total_cents: 5000 },
      groups: { provider: "p1" },
    });
    expect(flush).toHaveBeenCalledOnce();
  });

  it("sets $process_person_profile false for anonymous events", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    const { trackServerEvent } = await import("@/records/lib/posthog/track");
    await trackServerEvent({
      distinctId: "anon-1",
      event: "storefront_viewed",
      providerProfileId: "p1",
      processPersonProfile: false,
      properties: { provider_profile_id: "p1" },
    });
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: {
          provider_profile_id: "p1",
          $process_person_profile: false,
        },
        groups: { provider: "p1" },
      }),
    );
  });
});

describe("identifyProviderGroup", () => {
  beforeEach(() => {
    vi.resetModules();
    groupIdentify.mockReset();
    flush.mockReset();
    flush.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("no-ops when the PostHog key is missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const { identifyProviderGroup } = await import("@/records/lib/posthog/group");
    await identifyProviderGroup({
      providerProfileId: "p1",
      properties: { name: "Acme" },
    });
    expect(groupIdentify).not.toHaveBeenCalled();
  });

  it("calls groupIdentify and flushes", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    const { identifyProviderGroup } = await import("@/records/lib/posthog/group");
    await identifyProviderGroup({
      providerProfileId: "p1",
      properties: { name: "Acme", slug: "acme" },
    });
    expect(groupIdentify).toHaveBeenCalledWith({
      groupType: "provider",
      groupKey: "p1",
      properties: { name: "Acme", slug: "acme" },
    });
    expect(flush).toHaveBeenCalledOnce();
  });
});
