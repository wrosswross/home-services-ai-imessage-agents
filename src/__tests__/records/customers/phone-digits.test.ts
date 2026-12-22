import { describe, expect, it } from "vitest";

import { phoneDigitsKey } from "@/records/lib/customers/phone-digits";

// `phoneDigitsKey` is the shared comparison key for "does this stored
// Customer.phone match this contact phone", regardless of which entry point
// wrote it (manual form, quote/invoice picker, storefront booking, or a
// bulk-uploaded spreadsheet). See src/app/api/customers/route.ts (GET ?q=)
// and src/lib/customers/dossier.ts (findCrmByContact) for the two call sites.
describe("phoneDigitsKey", () => {
  it("returns null for null/undefined/empty input", () => {
    expect(phoneDigitsKey(null)).toBeNull();
    expect(phoneDigitsKey(undefined)).toBeNull();
    expect(phoneDigitsKey("")).toBeNull();
  });

  it("returns null when the value has no digits at all", () => {
    expect(phoneDigitsKey("n/a")).toBeNull();
  });

  it("strips formatting punctuation from a manually-typed US number", () => {
    expect(phoneDigitsKey("(212) 100-0001")).toBe("2121000001");
  });

  it("takes the last 10 digits of a strict E.164 number", () => {
    // This is the format the messaging side's messaging participants always use
    // (actor.phoneE164 / participant.phoneE164).
    expect(phoneDigitsKey("+12121000001")).toBe("2121000001");
  });

  // Root cause of an earlier bug: the messaging side's identity normalizer
  // (the messaging side/src/lib/identity/normalize.ts `normalizePhone`, ported
  // byte-for-byte into village as `normalizePhoneStrict`) intentionally does
  // NOT strip an already-present leading "1" from a bare (no "+") input ,
  // it always prepends another "+1". A bulk-upload spreadsheet cell like
  // "12121000001" or "1-212-100-0001" (already has the country code, no "+")
  // round-trips through `tryNormalizePhone` to "+112121000001"; a
  // double-prefixed value that a literal string/`contains` comparison against
  // the messaging participant's real "+12121000001" would never match.
  // Comparing by the last 10 digits neutralizes the extra leading "1".
  it("matches a bulk-import double-prefixed number to its real E.164 form", () => {
    const bulkImportedPhone = "+112121000001"; // from convert-row.ts -> tryNormalizePhone("12121000001")
    const messagingParticipantPhone = "+12121000001"; // real E.164 from the SMS/iMessage thread
    expect(phoneDigitsKey(bulkImportedPhone)).toBe(phoneDigitsKey(messagingParticipantPhone));
    expect(phoneDigitsKey(bulkImportedPhone)).toBe("2121000001");
  });

  it("matches regardless of which side has extra formatting punctuation", () => {
    const dashboardTyped = "212.100.0001";
    const e164 = "+12121000001";
    expect(phoneDigitsKey(dashboardTyped)).toBe(phoneDigitsKey(e164));
  });

  it("returns the raw digits unchanged for a short (<=10 digit) value", () => {
    expect(phoneDigitsKey("5551234")).toBe("5551234");
  });
});
