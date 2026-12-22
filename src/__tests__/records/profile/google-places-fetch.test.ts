import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

function jsonRes(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe("google-places/fetch-place-details", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.GOOGLE_PLACES_API_KEY;
  });

  it("maps autocomplete suggestions to predictions", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        suggestions: [
          {
            placePrediction: {
              placeId: "place-1",
              text: { text: "Sandy Springs, GA, USA" },
              structuredFormat: {
                mainText: { text: "Sandy Springs" },
                secondaryText: { text: "GA, USA" },
              },
            },
          },
        ],
      }),
    );
    const { fetchPlaceAutocomplete } = await import("@/records/lib/google-places/fetch-place-details");
    const out = await fetchPlaceAutocomplete("sandy");
    expect(out).toEqual([
      {
        placeId: "place-1",
        primaryText: "Sandy Springs",
        secondaryText: "GA, USA",
        description: "Sandy Springs, GA, USA",
      },
    ]);
  });

  it("returns [] for short queries without calling the API", async () => {
    const { fetchPlaceAutocomplete } = await import("@/records/lib/google-places/fetch-place-details");
    expect(await fetchPlaceAutocomplete("a")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetchPlaceDetails prefers shortFormattedAddress as the label", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        id: "place-1",
        shortFormattedAddress: "Sandy Springs, GA",
        formattedAddress: "Sandy Springs, GA, USA",
      }),
    );
    const { fetchPlaceDetails } = await import("@/records/lib/google-places/fetch-place-details");
    const out = await fetchPlaceDetails("place-1");
    expect(out).toEqual({
      placeId: "place-1",
      formattedAddress: "Sandy Springs, GA",
    });
  });

  it("throws MissingPlacesKeyError when the key is absent", async () => {
    delete process.env.GOOGLE_PLACES_API_KEY;
    const mod = await import("@/records/lib/google-places/fetch-place-details");
    await expect(mod.fetchPlaceAutocomplete("sandy")).rejects.toBeInstanceOf(
      mod.MissingPlacesKeyError,
    );
    await expect(mod.fetchPlaceDetails("place-1")).rejects.toBeInstanceOf(
      mod.MissingPlacesKeyError,
    );
  });

  it("throws PlacesUpstreamError on a non-2xx upstream response", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes("quota exceeded", false, 429));
    const mod = await import("@/records/lib/google-places/fetch-place-details");
    await expect(mod.fetchPlaceAutocomplete("sandy")).rejects.toBeInstanceOf(
      mod.PlacesUpstreamError,
    );
  });
});

describe("google-places address mode (calendar booking)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    process.env.GOOGLE_PLACES_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.GOOGLE_PLACES_API_KEY;
  });

  it("fetchAddressAutocomplete requests the 'geocode' type collection", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        suggestions: [
          {
            placePrediction: {
              placeId: "addr-1",
              text: { text: "123 Oak St, Atlanta, GA, USA" },
              structuredFormat: {
                mainText: { text: "123 Oak St" },
                secondaryText: { text: "Atlanta, GA, USA" },
              },
            },
          },
        ],
      }),
    );
    const { fetchAddressAutocomplete } = await import("@/records/lib/google-places/fetch-place-details");
    const out = await fetchAddressAutocomplete("123 oak");
    expect(out[0]).toEqual({
      placeId: "addr-1",
      primaryText: "123 Oak St",
      secondaryText: "Atlanta, GA, USA",
      description: "123 Oak St, Atlanta, GA, USA",
    });
    const requestInit = fetchMock.mock.calls[0]?.[1] as { body?: string } | undefined;
    const body = JSON.parse(String(requestInit?.body));
    expect(body.includedPrimaryTypes).toEqual(["geocode"]);
  });

  it("fetchAddressDetails returns geocode + parsed components", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        id: "addr-1",
        formattedAddress: "123 Oak St, Atlanta, GA 30342, USA",
        location: { latitude: 33.92, longitude: -84.37 },
        addressComponents: [
          { longText: "123", shortText: "123", types: ["street_number"] },
          { longText: "Oak Street", shortText: "Oak St", types: ["route"] },
          { longText: "Atlanta", shortText: "Atlanta", types: ["locality"] },
          {
            longText: "Georgia",
            shortText: "GA",
            types: ["administrative_area_level_1"],
          },
          { longText: "30342", shortText: "30342", types: ["postal_code"] },
        ],
      }),
    );
    const { fetchAddressDetails } = await import("@/records/lib/google-places/fetch-place-details");
    const out = await fetchAddressDetails("addr-1");
    expect(out).toEqual({
      placeId: "addr-1",
      formattedAddress: "123 Oak St, Atlanta, GA 30342, USA",
      latitude: 33.92,
      longitude: -84.37,
      addressLine1: "123 Oak Street",
      city: "Atlanta",
      state: "GA",
      zip: "30342",
    });
  });

  it("parseAddressComponents falls back through locality variants and nulls", async () => {
    const { parseAddressComponents } = await import("@/records/lib/google-places/fetch-place-details");
    // No locality, only postal_town; missing street_number/zip.
    const parsed = parseAddressComponents([
      { longText: "Main Road", shortText: "Main Rd", types: ["route"] },
      { longText: "Smalltown", shortText: "Smalltown", types: ["postal_town"] },
      {
        longText: "Texas",
        shortText: "TX",
        types: ["administrative_area_level_1"],
      },
    ]);
    expect(parsed).toEqual({
      addressLine1: "Main Road",
      city: "Smalltown",
      state: "TX",
      zip: "",
    });
  });
});
