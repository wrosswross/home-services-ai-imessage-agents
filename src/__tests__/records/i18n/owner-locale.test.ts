import { describe, expect, it } from "vitest";

import {
  localizedAppPath,
  ownerLocaleFromMetadata,
  ownerLocaleRedirectPath,
} from "@/records/lib/i18n/owner-locale";

describe("owner locale helpers", () => {
  it("reads only languages Village offers", () => {
    expect(ownerLocaleFromMetadata({ locale: "es" })).toBe("es");
    expect(ownerLocaleFromMetadata({ locale: "fr" })).toBeNull();
    expect(ownerLocaleFromMetadata(null)).toBeNull();
    expect(ownerLocaleFromMetadata({})).toBeNull();
  });

  it("prefixes unprefixed paths for a non-English saved language", () => {
    expect(ownerLocaleRedirectPath({ requestPath: "/dashboard", savedLocale: "es" })).toBe(
      "/es/dashboard",
    );
    expect(ownerLocaleRedirectPath({ requestPath: "/", savedLocale: "ru" })).toBe("/ru");
    expect(ownerLocaleRedirectPath({ requestPath: "/es/dashboard", savedLocale: "es" })).toBeNull();
    expect(ownerLocaleRedirectPath({ requestPath: "/en/dashboard", savedLocale: "es" })).toBeNull();
    expect(ownerLocaleRedirectPath({ requestPath: "/dashboard", savedLocale: "en" })).toBeNull();
    expect(ownerLocaleRedirectPath({ requestPath: "/dashboard", savedLocale: null })).toBeNull();
  });

  it("builds app paths with English unprefixed", () => {
    expect(localizedAppPath("/dashboard", "es")).toBe("/es/dashboard");
    expect(localizedAppPath("/dashboard", "en")).toBe("/dashboard");
    expect(localizedAppPath("/dashboard", null)).toBe("/dashboard");
  });
});
