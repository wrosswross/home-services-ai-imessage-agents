import { describe, it, expect } from "vitest";
import { formatInvoiceNumber, generateInvoiceToken } from "@/records/lib/validations/invoice";

describe("formatInvoiceNumber", () => {
  it("formats single digit with leading zeros", () => {
    expect(formatInvoiceNumber(1)).toBe("VLG-0001");
  });

  it("formats double digit with leading zeros", () => {
    expect(formatInvoiceNumber(42)).toBe("VLG-0042");
  });

  it("formats triple digit with leading zero", () => {
    expect(formatInvoiceNumber(999)).toBe("VLG-0999");
  });

  it("formats four digit number without padding", () => {
    expect(formatInvoiceNumber(1234)).toBe("VLG-1234");
  });

  it("formats five digit number (exceeds 4 chars)", () => {
    expect(formatInvoiceNumber(10000)).toBe("VLG-10000");
  });

  it("formats sequential numbers correctly", () => {
    const numbers = [1, 2, 3, 10, 100, 1000];
    const formatted = numbers.map(formatInvoiceNumber);
    expect(formatted).toEqual([
      "VLG-0001",
      "VLG-0002",
      "VLG-0003",
      "VLG-0010",
      "VLG-0100",
      "VLG-1000",
    ]);
  });
});

describe("generateInvoiceToken", () => {
  it("generates a 32-character string", () => {
    expect(generateInvoiceToken()).toHaveLength(32);
  });

  it("generates URL-safe characters only", () => {
    expect(generateInvoiceToken()).toMatch(/^[A-Za-z0-9]+$/);
  });

  it("generates unique tokens", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => generateInvoiceToken()));
    expect(tokens.size).toBe(100);
  });
});
