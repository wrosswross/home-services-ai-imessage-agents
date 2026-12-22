import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const envState = vi.hoisted(() => ({
  GOOGLE_PLACES_API_KEY: "test-places-key" as string | undefined,
}));

vi.mock("@/lib/env", () => ({
  env: envState,
}));

import { geocodeAddress } from "@/lib/address/geocode-address";

describe("geocodeAddress", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    envState.GOOGLE_PLACES_API_KEY = "test-places-key";
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns null without fetching when parts are placeholders", async () => {
    const result = await geocodeAddress({
      addressLine1: "-",
      city: "\u2014",
      state: "TBD",
      zip: "00000",
    });
    expect(result).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("returns the first result coords on success", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        places: [{ location: { latitude: 33.78, longitude: -84.29 } }],
      }),
    } as Response);

    const result = await geocodeAddress({
      addressLine1: "58 Druid Hills Rd NE",
      city: "Decatur",
      state: "GA",
      zip: "30033",
    });

    expect(result).toEqual({ latitude: 33.78, longitude: -84.29 });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
    expect(url).toBe("https://places.googleapis.com/v1/places:searchText");
    expect((init as RequestInit).headers).toEqual(
      expect.objectContaining({ "X-Goog-FieldMask": "places.location" }),
    );
  });

  it("returns null when Places responds non-ok", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: false,
      status: 403,
    } as Response);

    const result = await geocodeAddress({
      addressLine1: "58 Druid Hills Rd NE",
      city: "Decatur",
    });
    expect(result).toBeNull();
  });

  it("returns null when the API key is unset", async () => {
    envState.GOOGLE_PLACES_API_KEY = undefined;
    const result = await geocodeAddress({
      addressLine1: "58 Druid Hills Rd NE",
      city: "Decatur",
    });
    expect(result).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
