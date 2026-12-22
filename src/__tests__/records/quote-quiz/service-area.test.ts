import { describe, expect, it } from "vitest";

import {
  decideServiceArea,
  formatQuizArea,
  hasServiceArea,
  haversineMiles,
  normalizeZip,
  providerServiceAreaFrom,
  quizAreaPrefill,
  quizServiceAreaLabel,
  sanitizeQuizArea,
  type ProviderServiceArea,
} from "@/records/lib/quote-quiz/service-area";

// Roswell, GA and nearby points (approximate town centers).
const ROSWELL = { latitude: 34.0232, longitude: -84.3616 };
const ALPHARETTA = { latitude: 34.0754, longitude: -84.2941 }; // ~5 mi
const ATHENS = { latitude: 33.9519, longitude: -83.3576 }; // ~58 mi

const area = (over: Partial<ProviderServiceArea> = {}): ProviderServiceArea => ({
  zips: [],
  placeIds: [],
  radiusMiles: null,
  centers: [],
  ...over,
});

describe("decideServiceArea", () => {
  it("is in area when the ZIP is on the provider's list", () => {
    expect(
      decideServiceArea(area({ zips: ["30075", "30076"] }), {
        zip: "30076",
        latitude: null,
        longitude: null,
      }),
    ).toBe("in");
  });

  it("matches a ZIP+4 against the five-digit list", () => {
    expect(
      decideServiceArea(area({ zips: ["30075"] }), {
        zip: "30075-1234",
        latitude: null,
        longitude: null,
      }),
    ).toBe("in");
  });

  it("is in area within the radius of the profile's point, even off the ZIP list", () => {
    expect(
      decideServiceArea(area({ zips: ["30075"], radiusMiles: 10, centers: [ROSWELL] }), {
        zip: "30009",
        ...ALPHARETTA,
      }),
    ).toBe("in");
  });

  it("is outside when beyond the radius and not on the ZIP list", () => {
    expect(
      decideServiceArea(area({ zips: ["30075"], radiusMiles: 10, centers: [ROSWELL] }), {
        zip: "30601",
        ...ATHENS,
      }),
    ).toBe("out");
  });

  it("is outside when only ZIPs are set and a different ZIP is given", () => {
    expect(
      decideServiceArea(area({ zips: ["30075"] }), {
        zip: "30601",
        latitude: null,
        longitude: null,
      }),
    ).toBe("out");
  });

  it("can't tell for a town with no ZIP when only ZIPs are set", () => {
    expect(decideServiceArea(area({ zips: ["30075"] }), { zip: null, ...ATHENS })).toBe("unknown");
  });

  it("counts the booking-page towns: a picked town, its ZIP, or the radius around it", () => {
    const towns = providerServiceAreaFrom({
      serviceAreaZips: [],
      serviceRadiusMiles: 10,
      latitude: null,
      longitude: null,
      serviceLocations: [{ placeId: "pid-roswell", zip: "30075", ...ROSWELL }],
    });
    expect(hasServiceArea(towns)).toBe(true);
    expect(
      decideServiceArea(towns, {
        placeId: "pid-roswell",
        zip: null,
        latitude: null,
        longitude: null,
      }),
    ).toBe("in");
    expect(decideServiceArea(towns, { zip: "30075", latitude: null, longitude: null })).toBe("in");
    expect(decideServiceArea(towns, { zip: "30009", ...ALPHARETTA })).toBe("in");
    expect(decideServiceArea(towns, { zip: "30601", ...ATHENS })).toBe("out");
  });

  it("treats a provider with no area as serving everywhere (the check is skipped)", () => {
    const none = area();
    expect(hasServiceArea(none)).toBe(false);
    expect(decideServiceArea(none, { zip: "30601", ...ATHENS })).toBe("in");
    // A radius without a point (or a zero radius) is not an area either.
    expect(hasServiceArea(area({ radiusMiles: 15 }))).toBe(false);
    expect(hasServiceArea(area({ radiusMiles: 0, centers: [ROSWELL] }))).toBe(false);
    expect(hasServiceArea(area({ radiusMiles: 15, centers: [ROSWELL] }))).toBe(true);
    expect(hasServiceArea(area({ zips: ["30075"] }))).toBe(true);
  });
});

describe("haversineMiles", () => {
  it("measures real distances", () => {
    expect(haversineMiles(ROSWELL, ROSWELL)).toBe(0);
    expect(haversineMiles(ROSWELL, ALPHARETTA)).toBeGreaterThan(4);
    expect(haversineMiles(ROSWELL, ALPHARETTA)).toBeLessThan(6);
    expect(haversineMiles(ROSWELL, ATHENS)).toBeGreaterThan(50);
  });
});

describe("providerServiceAreaFrom", () => {
  it("reads Prisma Decimals and drops malformed ZIPs", () => {
    const decimal = (v: number) => ({ toString: () => String(v) });
    expect(
      providerServiceAreaFrom({
        serviceAreaZips: ["30075", " 30076 ", "bad", "30075"],
        serviceRadiusMiles: 0,
        latitude: decimal(34.0232),
        longitude: decimal(-84.3616),
      }),
    ).toEqual({ zips: ["30075", "30076"], placeIds: [], radiusMiles: null, centers: [ROSWELL] });
  });

  it("has no center without both coordinates", () => {
    expect(
      providerServiceAreaFrom({
        serviceAreaZips: [],
        serviceRadiusMiles: 10,
        latitude: null,
        longitude: -84.3,
      }).centers,
    ).toEqual([]);
  });
});

describe("normalizeZip", () => {
  it("keeps five digits only", () => {
    expect(normalizeZip("30075")).toBe("30075");
    expect(normalizeZip("30075-1234")).toBe("30075");
    expect(normalizeZip("3007")).toBeNull();
    expect(normalizeZip("Roswell")).toBeNull();
    expect(normalizeZip(null)).toBeNull();
  });
});

describe("quizServiceAreaLabel", () => {
  it("lists up to three booking-page towns, else the area label, never ZIPs", () => {
    expect(
      quizServiceAreaLabel({
        neighborhood: "Roswell, GA",
        serviceLocations: [
          { label: "Roswell, GA, USA" },
          { label: "Alpharetta, GA" },
          { label: "Milton, GA" },
          { label: "Cumming, GA" },
        ],
      }),
    ).toBe("Roswell, Alpharetta, Milton");
    expect(quizServiceAreaLabel({ neighborhood: " Roswell, GA ", serviceLocations: [] })).toBe(
      "Roswell, GA",
    );
    expect(quizServiceAreaLabel({ neighborhood: null, serviceLocations: [] })).toBeNull();
  });
});

describe("quizAreaPrefill", () => {
  it("takes the ZIP, town and state from a picked postal code", () => {
    expect(
      quizAreaPrefill({
        query: "30075, Roswell, GA, USA",
        prediction: { primaryText: "30075", secondaryText: "Roswell, GA, USA" },
        town: "Roswell",
      }),
    ).toEqual({ city: "Roswell", state: "GA", zip: "30075" });
  });

  it("takes the town and state from a picked city", () => {
    expect(
      quizAreaPrefill({
        query: "Roswell, GA, USA",
        prediction: { primaryText: "Roswell", secondaryText: "GA, USA" },
        town: "Roswell",
      }),
    ).toEqual({ city: "Roswell", state: "GA", zip: null });
  });

  it("uses a typed ZIP when nothing was picked, and never a ZIP as the city", () => {
    expect(quizAreaPrefill({ query: "30075", prediction: null, town: null })).toEqual({
      city: null,
      state: null,
      zip: "30075",
    });
  });
});

describe("sanitizeQuizArea", () => {
  it("keeps well-formed parts and drops the rest", () => {
    expect(sanitizeQuizArea({ city: " Roswell ", state: "ga", zip: "30075" })).toEqual({
      city: "Roswell",
      state: "GA",
      zip: "30075",
    });
    expect(sanitizeQuizArea({ city: "x".repeat(101), state: "Georgia", zip: "abc" })).toBeNull();
    expect(sanitizeQuizArea("Roswell")).toBeNull();
    expect(sanitizeQuizArea(undefined)).toBeNull();
  });

  it("formats for the lead text", () => {
    expect(formatQuizArea({ city: "Roswell", state: "GA", zip: "30075" })).toBe(
      "Roswell, GA 30075",
    );
    expect(formatQuizArea({ city: null, state: null, zip: "30075" })).toBe("30075");
  });
});
