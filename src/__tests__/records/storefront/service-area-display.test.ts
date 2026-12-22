import { describe, expect, it } from "vitest";
import {
  formatServiceAreaCities,
  formatServiceAreaChipText,
  formatServiceAreaLine,
  formatServesPill,
  simplifyLocationLabel,
} from "@/records/lib/storefront/service-area-display";

describe("simplifyLocationLabel", () => {
  it("keeps the primary place name before comma", () => {
    expect(simplifyLocationLabel("Buckhead, GA 30625, USA")).toBe("Buckhead");
    expect(simplifyLocationLabel("Brookhaven, GA")).toBe("Brookhaven");
  });
});

describe("formatServiceAreaCities", () => {
  it("joins simplified city names", () => {
    expect(
      formatServiceAreaCities(
        [
          { label: "Buckhead, GA 30625, USA" },
          { label: "Brookhaven, GA" },
          { label: "Sandy Springs, GA 30342, USA" },
        ],
        null,
      ),
    ).toBe("Buckhead, Brookhaven, Sandy Springs");
  });

  it("appends radius without extra space before plus", () => {
    expect(formatServiceAreaCities([{ label: "Midtown" }], 10)).toBe("Midtown +10 mi");
  });
});

describe("formatServiceAreaLine", () => {
  it("returns null when there are no locations", () => {
    expect(formatServiceAreaLine([], 10)).toBeNull();
  });

  it("joins neighborhood labels", () => {
    expect(formatServiceAreaLine([{ label: "Midtown" }, { label: "Buckhead" }], null)).toBe(
      "Midtown, Buckhead",
    );
  });

  it("appends radius when configured", () => {
    expect(formatServiceAreaLine([{ label: "Midtown" }], 15)).toBe("Midtown + 15 mi");
  });
});

describe("formatServesPill", () => {
  it("prefixes the service area line", () => {
    expect(formatServesPill([{ label: "Midtown" }], null)).toBe("Serves Midtown");
  });

  it("returns null when area is empty", () => {
    expect(formatServesPill([], null)).toBeNull();
  });
});

describe("formatServiceAreaChipText", () => {
  it("returns null when there are no locations", () => {
    expect(formatServiceAreaChipText([], 10)).toBeNull();
  });

  it("joins up to two area names with a middle dot", () => {
    expect(
      formatServiceAreaChipText(
        [{ label: "Buckhead, GA 30625, USA" }, { label: "Brookhaven, GA" }],
        null,
      ),
    ).toBe("Buckhead · Brookhaven");
  });

  it("truncates after the second area name and keeps the radius suffix visible", () => {
    expect(
      formatServiceAreaChipText(
        [
          { label: "Buckhead, GA 30625, USA" },
          { label: "Brookhaven, GA" },
          { label: "Sandy Springs, GA 30342, USA" },
        ],
        10,
      ),
    ).toBe("Buckhead · Brookhaven… +10 mi");
  });

  it("appends the radius suffix without an ellipsis when two or fewer areas exist", () => {
    expect(formatServiceAreaChipText([{ label: "Midtown" }], 10)).toBe("Midtown +10 mi");
  });

  it("omits the radius suffix when no radius is configured", () => {
    expect(formatServiceAreaChipText([{ label: "Midtown" }], null)).toBe("Midtown");
  });
});
