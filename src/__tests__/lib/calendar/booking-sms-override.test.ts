import { describe, expect, it } from "vitest";
import {
  BOOKING_SMS_OVERRIDE_MAX,
  parseBookingSmsBodyOverride,
} from "@/lib/calendar/booking-sms-override";

describe("parseBookingSmsBodyOverride", () => {
  it("leaves a missing field undefined so legacy events stay identical", () => {
    expect(parseBookingSmsBodyOverride(undefined)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it("rejects empty, placeholder, oversize, and non-string values", () => {
    expect(parseBookingSmsBodyOverride("")).toEqual({
      ok: false,
      error: "empty",
    });
    expect(parseBookingSmsBodyOverride("Hi [Date]")).toEqual({
      ok: false,
      error: "placeholder",
    });
    expect(
      parseBookingSmsBodyOverride("x".repeat(BOOKING_SMS_OVERRIDE_MAX + 1)),
    ).toEqual({ ok: false, error: "oversize" });
    expect(parseBookingSmsBodyOverride(12)).toEqual({
      ok: false,
      error: "invalid",
    });
  });
});
