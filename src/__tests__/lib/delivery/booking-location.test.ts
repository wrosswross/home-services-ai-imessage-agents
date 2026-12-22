import { describe, expect, it } from "vitest";

import {
  appleMapsLinkForAddress,
  formatBookingAddress,
  formatBookingLocationLine,
} from "@/lib/delivery/booking-location";

describe("booking-location", () => {
  it("joins street, city, state, and zip", () => {
    expect(
      formatBookingAddress({
        addressLine1: "240 Laurel Circle",
        city: "Roswell",
        state: "GA",
        zip: "30076",
      }),
    ).toBe("240 Laurel Circle, Roswell, GA 30076");
  });

  it("drops em-dash and 00000 placeholders", () => {
    expect(
      formatBookingAddress({
        addressLine1: "240 Laurel Circle",
        city: "\u2014",
        state: "\u2014",
        zip: "00000",
      }),
    ).toBe("240 Laurel Circle");
  });

  it("builds a tappable Apple Maps URL", () => {
    const addr = "240 Laurel Circle, Roswell, GA 30076";
    expect(appleMapsLinkForAddress(addr)).toBe(
      "https://maps.apple.com/?q=240%20Laurel%20Circle%2C%20Roswell%2C%20GA%2030076",
    );
    expect(formatBookingLocationLine({
      addressLine1: "240 Laurel Circle",
      city: "Roswell",
      state: "GA",
      zip: "30076",
    })).toContain("https://maps.apple.com/?q=");
  });
});
