import { describe, expect, it } from "vitest";

import { buildPreferencesView } from "@/lib/provider/apply-preferences-patch";

describe("buildPreferencesView needs_you_sms_nudges", () => {
  const base = {
    preferredLanguage: "en" as const,
    proactiveEnabled: true,
    quietHoursStart: null,
    quietHoursEnd: null,
    quietHoursTimezone: null,
    toolPolicy: {},
  };

  it("defaults Needs You SMS digest off when sms policy is unset", () => {
    const view = buildPreferencesView({
      ...base,
      channelPolicy: { email: { dailyDigest: true } },
    });
    const cap = view.capabilities.find((c) => c.id === "needs_you_sms_nudges");
    expect(cap).toEqual({
      id: "needs_you_sms_nudges",
      section: "communication",
      enabled: false,
    });
  });

  it("reports enabled when channelPolicy.sms.needsYouNudges is true", () => {
    const view = buildPreferencesView({
      ...base,
      channelPolicy: { sms: { needsYouNudges: true } },
    });
    const cap = view.capabilities.find((c) => c.id === "needs_you_sms_nudges");
    expect(cap?.enabled).toBe(true);
  });
});
