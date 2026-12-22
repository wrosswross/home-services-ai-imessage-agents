import { describe, expect, it } from "vitest";

import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";

describe("resolveBookingServiceLabel", () => {
  it("prefers the booking's custom name over the menu item and category", () => {
    expect(
      resolveBookingServiceLabel({
        customServiceName: "Two Maintenance Washes",
        providerServiceName: "House wash",
        categoryName: "Pressure Washing",
      }),
    ).toBe("Two Maintenance Washes");
  });

  it("uses the provider's menu item when there is no custom name", () => {
    expect(
      resolveBookingServiceLabel({
        customServiceName: null,
        providerServiceName: "House wash",
        categoryName: "Pressure Washing",
      }),
    ).toBe("House wash");
  });

  it("falls back to the category last", () => {
    expect(
      resolveBookingServiceLabel({
        customServiceName: null,
        providerServiceName: null,
        categoryName: "Lawn care",
      }),
    ).toBe("Lawn care");
  });

  it("never uses the generic category Other, in any casing", () => {
    expect(resolveBookingServiceLabel({ categoryName: "Other" })).toBeNull();
    expect(resolveBookingServiceLabel({ categoryName: "  other " })).toBeNull();
    expect(resolveBookingServiceLabel({ categoryName: "OTHER" })).toBeNull();
    expect(
      resolveBookingServiceLabel({
        customServiceName: "Maintenance Washes",
        categoryName: "Other",
      }),
    ).toBe("Maintenance Washes");
  });

  it("trims whitespace and skips blank names", () => {
    expect(
      resolveBookingServiceLabel({
        customServiceName: "   ",
        providerServiceName: "  Gutter clean  ",
        categoryName: "Gutters",
      }),
    ).toBe("Gutter clean");
    expect(
      resolveBookingServiceLabel({
        customServiceName: "",
        providerServiceName: "",
        categoryName: "",
      }),
    ).toBeNull();
    expect(resolveBookingServiceLabel({})).toBeNull();
  });
});
