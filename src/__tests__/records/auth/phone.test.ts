import { describe, expect, it } from "vitest";

import {
  toE164,
  authPhoneToE164,
  normalizePhoneStrict,
  tryNormalizePhoneStrict,
  isNonRoutableNanpPhone,
  InvalidPhoneError,
} from "@/records/lib/auth/phone";

// These mirror the messaging side/src/__tests__/identity/normalize.test.ts
// (normalizePhone / tryNormalizePhone) case-for-case, so village's strict
// normalizer stays byte-for-byte parity with comms' identity normalizer.
// If you change one side, change the other in the same PR.
describe("normalizePhoneStrict (comms parity)", () => {
  it("formats US number with parens", () => {
    expect(normalizePhoneStrict("(404) 555-0101")).toBe("+14045550101");
  });

  it("formats US number with dashes", () => {
    expect(normalizePhoneStrict("404-555-0101")).toBe("+14045550101");
  });

  it("formats US number with dots", () => {
    expect(normalizePhoneStrict("404.555.0101")).toBe("+14045550101");
  });

  it("passes through a valid E.164 number unchanged", () => {
    expect(normalizePhoneStrict("+14045550101")).toBe("+14045550101");
  });

  it("formats a UK number with spaces", () => {
    expect(normalizePhoneStrict("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("handles international number with dashes", () => {
    expect(normalizePhoneStrict("+1-800-555-0199")).toBe("+18005550199");
  });

  // Both village and comms used to prepend a second "+1" here, producing the
  // unroutable "+114045550101" that dropped providers out of their own Blooio
  // group chats. Fixed on both sides; these must stay in agreement.
  it("does not double the country code on a bare 11-digit NANP number", () => {
    expect(normalizePhoneStrict("14045550101")).toBe("+14045550101");
  });

  it("still prepends +1 to a bare 10-digit NANP number", () => {
    expect(normalizePhoneStrict("4045550101")).toBe("+14045550101");
  });

  it("handles number with spaces only", () => {
    expect(normalizePhoneStrict("  (404) 555-0101  ")).toBe("+14045550101");
  });

  it("throws InvalidPhoneError for alphabetic input", () => {
    expect(() => normalizePhoneStrict("hello")).toThrow(InvalidPhoneError);
  });

  it("throws InvalidPhoneError for empty string", () => {
    expect(() => normalizePhoneStrict("")).toThrow(InvalidPhoneError);
  });

  it("throws for too-short number (4 digits)", () => {
    expect(() => normalizePhoneStrict("1234")).toThrow(InvalidPhoneError);
  });

  it("throws for too-long number (16+ digits)", () => {
    expect(() => normalizePhoneStrict("+1234567890123456")).toThrow(InvalidPhoneError);
  });

  it("throws for number starting with +0", () => {
    expect(() => normalizePhoneStrict("+0123456789")).toThrow(InvalidPhoneError);
  });
});

describe("tryNormalizePhoneStrict (comms parity)", () => {
  it("returns normalized value on success", () => {
    expect(tryNormalizePhoneStrict("(404) 555-0101")).toBe("+14045550101");
  });

  it("returns null for invalid input", () => {
    expect(tryNormalizePhoneStrict("hello")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(tryNormalizePhoneStrict("")).toBeNull();
  });

  it("returns null for too-short number", () => {
    expect(tryNormalizePhoneStrict("123")).toBeNull();
  });

  it("returns null for garbage input mixed with a few digits", () => {
    expect(tryNormalizePhoneStrict("abc-123")).toBeNull();
  });
});

// Supabase stores auth.users.phone as E.164 minus the "+", so the country code
// is always already there. Sending these through the NANP-defaulting strict
// normalizer produced "+1380680732202" for Ukrainian providers.
describe("authPhoneToE164", () => {
  it("restores the plus on a NANP number", () => {
    expect(authPhoneToE164("14045550101")).toBe("+14045550101");
  });

  it("does not assume NANP for a non-US country code", () => {
    expect(authPhoneToE164("380680732202")).toBe("+380680732202");
    expect(authPhoneToE164("34617389086")).toBe("+34617389086");
    expect(authPhoneToE164("442079460958")).toBe("+442079460958");
  });

  it("is idempotent on a value that already has a plus", () => {
    expect(authPhoneToE164("+14045550101")).toBe("+14045550101");
  });

  it("returns null for empty or missing input", () => {
    expect(authPhoneToE164(null)).toBeNull();
    expect(authPhoneToE164(undefined)).toBeNull();
    expect(authPhoneToE164("")).toBeNull();
    expect(authPhoneToE164("abc")).toBeNull();
  });

  it("falls back to NANP for a bare 10-digit value", () => {
    expect(authPhoneToE164("4045550101")).toBe("+14045550101");
  });
});

// The lenient auth-OTP helper (toE164) stays separate because it must not
// throw on the login/signup/bind-phone path. On the leading-country-code case
// the two now agree; that agreement is the point, so assert it.
describe("toE164 (lenient, auth OTP path)", () => {
  it("agrees with the strict normalizer on a bare leading country code", () => {
    expect(toE164("14045550101")).toBe("+14045550101");
    expect(tryNormalizePhoneStrict("14045550101")).toBe("+14045550101");
  });

  it("still returns '' for input with no digits", () => {
    expect(toE164("hello")).toBe("");
  });
});

describe("isNonRoutableNanpPhone (comms parity)", () => {
  it("blocks reserved 555 exchange numbers used by screenshot seeds", () => {
    expect(isNonRoutableNanpPhone("+14045550118")).toBe(true);
    expect(isNonRoutableNanpPhone("+14045550175")).toBe(true);
    expect(isNonRoutableNanpPhone("+15558670001")).toBe(true);
  });

  it("allows a real NANP mobile number", () => {
    expect(isNonRoutableNanpPhone("+14041000001")).toBe(false);
    expect(isNonRoutableNanpPhone("+17701000001")).toBe(false);
  });
});
