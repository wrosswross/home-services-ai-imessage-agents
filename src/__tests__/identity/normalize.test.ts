import { describe, it, expect } from "vitest";

import {
  normalizePhone,
  tryNormalizePhone,
  isNonRoutableNanpPhone,
  normalizeEmail,
  parseEmailDisplayName,
  InvalidPhoneError,
  InvalidEmailError,
} from "@/lib/identity/normalize";

// ─── normalizePhone ───────────────────────────────────────────────────────────

describe("normalizePhone", () => {
  it("formats US number with parens", () => {
    expect(normalizePhone("(404) 555-0101")).toBe("+14045550101");
  });

  it("formats US number with dashes", () => {
    expect(normalizePhone("404-555-0101")).toBe("+14045550101");
  });

  it("formats US number with dots", () => {
    expect(normalizePhone("404.555.0101")).toBe("+14045550101");
  });

  it("passes through a valid E.164 number unchanged", () => {
    expect(normalizePhone("+14045550101")).toBe("+14045550101");
  });

  it("formats a UK number with spaces", () => {
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("handles international number with dashes", () => {
    expect(normalizePhone("+1-800-555-0199")).toBe("+18005550199");
  });

  // public.users.phone stores NANP numbers in this shape. Prepending a second
  // country code here produced unroutable "+11..." provider numbers in Blooio
  // group chats, so invoices went to threads the provider was not actually in.
  it("does not double the country code on a bare 11-digit NANP number", () => {
    expect(normalizePhone("14045550101")).toBe("+14045550101");
  });

  it("does not double the country code on a formatted 11-digit NANP number", () => {
    expect(normalizePhone("1 (404) 555-0101")).toBe("+14045550101");
  });

  it("still prepends +1 to a bare 10-digit NANP number", () => {
    expect(normalizePhone("4045550101")).toBe("+14045550101");
  });

  it("treats a bare 11-digit non-NANP number as a local number", () => {
    expect(normalizePhone("24045550101")).toBe("+124045550101");
  });

  it("handles number with spaces only", () => {
    expect(normalizePhone("  (404) 555-0101  ")).toBe("+14045550101");
  });

  it("throws InvalidPhoneError for alphabetic input", () => {
    expect(() => normalizePhone("hello")).toThrow(InvalidPhoneError);
  });

  it("throws InvalidPhoneError for empty string", () => {
    expect(() => normalizePhone("")).toThrow(InvalidPhoneError);
  });

  it("throws for too-short number (4 digits)", () => {
    expect(() => normalizePhone("1234")).toThrow(InvalidPhoneError);
  });

  it("throws for too-long number (16+ digits)", () => {
    expect(() => normalizePhone("+1234567890123456")).toThrow(InvalidPhoneError);
  });

  it("throws for number starting with +0", () => {
    expect(() => normalizePhone("+0123456789")).toThrow(InvalidPhoneError);
  });
});

// ─── tryNormalizePhone ────────────────────────────────────────────────────────

describe("tryNormalizePhone", () => {
  it("returns normalized value on success", () => {
    expect(tryNormalizePhone("(404) 555-0101")).toBe("+14045550101");
  });

  it("returns null for invalid input", () => {
    expect(tryNormalizePhone("hello")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(tryNormalizePhone("")).toBeNull();
  });

  it("returns null for too-short number", () => {
    expect(tryNormalizePhone("123")).toBeNull();
  });
});

describe("isNonRoutableNanpPhone", () => {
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

// ─── normalizeEmail ───────────────────────────────────────────────────────────

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail(" Jane.Doe@Example.Com ")).toBe("jane.doe@example.com");
  });

  it("accepts a plain lowercase email", () => {
    expect(normalizeEmail("user@example.com")).toBe("user@example.com");
  });

  it("accepts a subdomain email", () => {
    expect(normalizeEmail("user@mail.example.com")).toBe("user@mail.example.com");
  });

  it("accepts plus-addressing", () => {
    expect(normalizeEmail("user+tag@example.com")).toBe("user+tag@example.com");
  });

  it("throws InvalidEmailError for missing @", () => {
    expect(() => normalizeEmail("nodomain")).toThrow(InvalidEmailError);
  });

  it("throws for multiple @ signs", () => {
    expect(() => normalizeEmail("a@b@c.example.com")).toThrow(InvalidEmailError);
  });

  it("throws for empty local part", () => {
    expect(() => normalizeEmail("@example.com")).toThrow(InvalidEmailError);
  });

  it("throws for empty domain", () => {
    expect(() => normalizeEmail("user@")).toThrow(InvalidEmailError);
  });

  it("throws for domain without dot", () => {
    expect(() => normalizeEmail("user@localhost")).toThrow(InvalidEmailError);
  });

  it("throws for domain starting with dot", () => {
    expect(() => normalizeEmail("user@.example.com")).toThrow(InvalidEmailError);
  });

  it("throws for domain ending with dot", () => {
    expect(() => normalizeEmail("user@example.com.")).toThrow(InvalidEmailError);
  });

  it("throws for empty string", () => {
    expect(() => normalizeEmail("")).toThrow(InvalidEmailError);
  });
});

// ─── parseEmailDisplayName ────────────────────────────────────────────────────

describe("parseEmailDisplayName", () => {
  it('parses "Name <email>"', () => {
    expect(parseEmailDisplayName("Jane Doe <jane@example.com>")).toEqual({
      name: "Jane Doe",
      email: "jane@example.com",
    });
  });

  it('parses \'"Name" <email>\'', () => {
    expect(parseEmailDisplayName('"Jane Doe" <jane@example.com>')).toEqual({
      name: "Jane Doe",
      email: "jane@example.com",
    });
  });

  it('parses "<email>" with no name', () => {
    expect(parseEmailDisplayName("<jane@example.com>")).toEqual({
      name: null,
      email: "jane@example.com",
    });
  });

  it("parses bare email", () => {
    expect(parseEmailDisplayName("jane@example.com")).toEqual({
      name: null,
      email: "jane@example.com",
    });
  });

  it("lowercases the email in angle-bracket form", () => {
    expect(parseEmailDisplayName("Jane Doe <JANE@EXAMPLE.COM>")).toEqual({
      name: "Jane Doe",
      email: "jane@example.com",
    });
  });

  it("handles extra whitespace around name", () => {
    expect(parseEmailDisplayName("  Jane Doe  <jane@example.com>")).toEqual({
      name: "Jane Doe",
      email: "jane@example.com",
    });
  });

  it("returns null name for angle-bracket with empty name", () => {
    expect(parseEmailDisplayName("  <jane@example.com>")).toEqual({
      name: null,
      email: "jane@example.com",
    });
  });
});
