import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { GOOGLE_PLACES_API_KEY: "places-key", GOOGLE_MAPS_STATIC_API_KEY: "static-key" },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import {
  buildStaticMapUrl,
  computeDriveMatrix,
  resolveAddress,
  searchBusinesses,
} from "@/lib/prospect/google";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function json(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

describe("prospect google helpers", () => {
  it("builds an all-pairs matrix and falls back to the Places key for Routes", async () => {
    fetchMock.mockResolvedValue(
      json([
        { originIndex: 0, destinationIndex: 1, duration: "600s", distanceMeters: 5000, condition: "ROUTE_EXISTS" },
        { originIndex: 1, destinationIndex: 0, duration: "660s", distanceMeters: 5100, condition: "ROUTE_EXISTS" },
        { originIndex: 0, destinationIndex: 0, duration: "0s", distanceMeters: 0 },
        { originIndex: 1, destinationIndex: 1, duration: "0s", distanceMeters: 0 },
      ]),
    );
    const matrix = await computeDriveMatrix([
      { lat: 33.7, lng: -84.3 },
      { lat: 33.8, lng: -84.2 },
    ]);
    expect(matrix?.seconds).toEqual([[0, 600], [660, 0]]);
    expect(matrix?.meters).toEqual([[0, 5000], [5100, 0]]);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.headers["X-Goog-Api-Key"]).toBe("places-key");
    expect(JSON.parse(init.body).routingPreference).toBe("TRAFFIC_UNAWARE");
  });

  it("maps business listings", async () => {
    fetchMock.mockResolvedValue(
      json({
        places: [
          {
            id: "p1",
            displayName: { text: "Chaffee Lawn" },
            rating: 4.6,
            userRatingCount: 23,
            regularOpeningHours: { periods: [] },
            photos: [{}, {}],
          },
        ],
      }),
    );
    const [p] = await searchBusinesses("Chaffee Lawn Decatur", 3);
    expect(p).toMatchObject({
      placeId: "p1",
      name: "Chaffee Lawn",
      rating: 4.6,
      reviewCount: 23,
      hasHours: true,
      photoCount: 2,
      websiteUri: null,
    });
  });

  it("returns the corrected address with coordinates", async () => {
    fetchMock.mockResolvedValue(
      json({
        places: [
          {
            formattedAddress: "412 Oak St, Decatur, GA 30030, USA",
            location: { latitude: 33.77, longitude: -84.29 },
          },
        ],
      }),
    );
    expect(await resolveAddress("412 oak decatur")).toEqual({
      formattedAddress: "412 Oak St, Decatur, GA 30030, USA",
      location: { lat: 33.77, lng: -84.29 },
    });
  });

  it("builds a static map URL with labeled markers and a route line", () => {
    const url = new URL(
      buildStaticMapUrl({
        markers: [{ point: { lat: 1, lng: 2 }, label: "1" }],
        polyline: "abc",
      })!,
    );
    expect(url.searchParams.get("key")).toBe("static-key");
    expect(url.searchParams.getAll("markers")[0]).toBe("color:0x033B30|label:1|1.000000,2.000000");
    expect(url.searchParams.get("path")).toBe("color:0x033B30CC|weight:5|enc:abc");
  });
});
