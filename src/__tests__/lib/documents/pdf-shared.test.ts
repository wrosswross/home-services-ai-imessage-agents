import { describe, it, expect } from "vitest";

import {
  formatPhone,
  formatProviderLocation,
  resolveProviderUrl,
} from "@/lib/documents/pdf-shared";

describe("formatPhone", () => {
  it("formats E.164 US numbers for invoice Bill-to", () => {
    expect(formatPhone("+14045551212")).toBe("(404) 555-1212");
    expect(formatPhone("14045551212")).toBe("(404) 555-1212");
  });

  it("returns empty string when phone is missing", () => {
    expect(formatPhone(null)).toBe("");
    expect(formatPhone(undefined)).toBe("");
    expect(formatPhone("")).toBe("");
  });

  it("returns the original value when not a 10-digit US number", () => {
    expect(formatPhone("+442071838750")).toBe("+442071838750");
  });
});

describe("formatProviderLocation", () => {
  it("returns undefined when location is missing", () => {
    expect(formatProviderLocation(null)).toBeUndefined();
    expect(formatProviderLocation("   ")).toBeUndefined();
  });

  it("keeps a single locality and joins city/region parts", () => {
    expect(formatProviderLocation("Capitol Hill")).toBe("Capitol Hill");
    expect(formatProviderLocation("  Denver,  CO  ")).toBe("Denver, CO");
    expect(formatProviderLocation("Capitol Hill, Denver, CO")).toBe(
      "Capitol Hill, Denver, CO",
    );
  });
});

describe("resolveProviderUrl", () => {
  it("uses the enabled Village booking page instead of an external website", () => {
    expect(
      resolveProviderUrl(
        {
          externalWebsite: "provider.example",
          slug: "provider",
          storefrontEnabled: true,
        },
        "https://village.example.com/quotes/token",
      ),
    ).toBe("https://village.example.com/s/provider");
  });

  it("returns the enabled Village booking page", () => {
    expect(
      resolveProviderUrl(
        {
          externalWebsite: null,
          slug: "provider",
          storefrontEnabled: true,
        },
        "https://village.example.com/quotes/token",
      ),
    ).toBe("https://village.example.com/s/provider");
  });
});
