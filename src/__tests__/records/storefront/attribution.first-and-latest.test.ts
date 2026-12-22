import { describe, expect, it } from "vitest";
import {
  ATTRIBUTION_LATEST_SESSION_KEY,
  ATTRIBUTION_SESSION_KEY,
  parseAttributionInput,
  resolveFirstAndLatestAttribution,
} from "@/records/lib/storefront/attribution";

function memoryStore() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    store,
  };
}

describe("first-touch and latest-touch attribution", () => {
  it("keeps remembered first-touch and overwrites latest-touch on a later capture", () => {
    const storage = memoryStore();
    const firstVisit = resolveFirstAndLatestAttribution(
      parseAttributionInput({ utm_source: "instagram", utm_campaign: "spring" }),
      storage,
    );
    expect(firstVisit.firstTouch.utmSource).toBe("instagram");
    expect(firstVisit.latestTouch.utmSource).toBe("instagram");
    expect(storage.store.get(ATTRIBUTION_SESSION_KEY)).toContain("instagram");

    const later = resolveFirstAndLatestAttribution(
      parseAttributionInput({
        utm_source: "google",
        utm_medium: "cpc",
        form_id: "11111111-1111-4111-8111-111111111111",
      }),
      storage,
    );
    expect(later.firstTouch.utmSource).toBe("instagram");
    expect(later.firstTouch.utmCampaign).toBe("spring");
    expect(later.latestTouch.utmSource).toBe("google");
    expect(later.latestTouch.utmMedium).toBe("cpc");
    expect(later.latestTouch.formId).toBe("11111111-1111-4111-8111-111111111111");
    expect(storage.store.get(ATTRIBUTION_LATEST_SESSION_KEY)).toContain("google");
  });
});
