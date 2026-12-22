import { afterEach, describe, expect, it, vi } from "vitest";

import { buildProviderToolPrefs } from "@/lib/settings/tool-policy";
import { composeTools } from "@/lib/tools/compose";

const NAMES = ["get_lead_form_matches", "fix_lead_form_match", "undo_lead_form_fix"];

// Vinny's lead form tools only for providers on the
// rollout list (Village's META_LEAD_ADS_PROVIDER_PROFILE_IDS, decision 19).
describe("Meta lead ads gate in the provider registry", () => {
  afterEach(() => vi.unstubAllEnvs());

  const names = (prefs: ReturnType<typeof buildProviderToolPrefs> | null) =>
    composeTools("provider_dm", prefs, "provider").map((t) => t.name);

  it("off the list (or no prefs): none of the form tools", () => {
    for (const prefs of [buildProviderToolPrefs(null, null, {}), null]) {
      for (const name of NAMES) expect(names(prefs)).not.toContain(name);
    }
  });

  it("on the list: all three", () => {
    const prefs = buildProviderToolPrefs(null, null, { metaLeadAds: true });
    for (const name of NAMES) expect(names(prefs)).toContain(name);
  });

  it("reads the same env list as Village", async () => {
    vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", " ABC-1 ,def-2");
    vi.resetModules();
    const { isMetaLeadAdsOnForTenant } = await import("@/lib/provider/meta-lead-ads-rollout");
    expect(isMetaLeadAdsOnForTenant("abc-1")).toBe(true);
    expect(isMetaLeadAdsOnForTenant("zzz")).toBe(false);
  });
});
