import { describe, it, expect } from "vitest";

import {
  convertRow,
  parseDateToIso,
  parseMoneyToCents,
} from "@/lib/import/convert-row";
import type { ColumnMapping } from "@/lib/import/map-columns";

function emptyMapping(overrides: Partial<ColumnMapping>): ColumnMapping {
  return {
    name: null, firstName: null, lastName: null, phone: null, email: null,
    address: null, city: null, state: null, zip: null, firstJobDate: null,
    lastJobDate: null, notes: null, revenueTotal: null, revenueByServiceLine: [],
    ...overrides,
  };
}

describe("parseMoneyToCents", () => {
  it("handles currency strings, commas, and decimals", () => {
    expect(parseMoneyToCents("$1,234.56")).toBe(123456);
    expect(parseMoneyToCents("1,234")).toBe(123400);
    expect(parseMoneyToCents("1234.5")).toBe(123450);
    expect(parseMoneyToCents("19.99")).toBe(1999);
  });

  it("returns null for non-numeric input", () => {
    expect(parseMoneyToCents("")).toBeNull();
    expect(parseMoneyToCents("n/a")).toBeNull();
  });
});

describe("parseDateToIso", () => {
  it("parses the three common formats", () => {
    expect(parseDateToIso("2024-01-05")).toBe("2024-01-05");
    expect(parseDateToIso("1/5/2024")).toBe("2024-01-05");
    expect(parseDateToIso("Jan 5, 2024")).toBe("2024-01-05");
  });

  it("returns null for unparseable dates", () => {
    expect(parseDateToIso("someday")).toBeNull();
    expect(parseDateToIso("")).toBeNull();
  });
});

describe("convertRow", () => {
  it("assembles name from first+last, normalizes phone/email, converts money", () => {
    // cols: 0 first, 1 last, 2 phone, 3 email, 4 total
    const mapping = emptyMapping({
      firstName: 0, lastName: 1, phone: 2, email: 3, revenueTotal: 4,
    });
    const result = convertRow(
      ["Karen", "Smith", "(404) 555-1234", "Karen@Example.com", "$1,200.00"],
      mapping,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customer.name).toBe("Karen Smith");
    expect(result.customer.phone).toBe("+14045551234");
    expect(result.customer.email).toBe("karen@example.com");
    expect(result.customer.revenueTotalCents).toBe(120000);
  });

  it("sums service-line revenue when no total column is mapped", () => {
    // cols: 0 name, 1 mowing, 2 pressure washing
    const mapping = emptyMapping({
      name: 0,
      revenueByServiceLine: [
        { columnIndex: 1, serviceLineName: "Mowing" },
        { columnIndex: 2, serviceLineName: "Pressure Washing" },
      ],
    });
    const result = convertRow(["Bob", "$300", "$450.50"], mapping);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customer.revenueTotalCents).toBe(75050);
    expect(result.customer.revenueByServiceLine).toEqual([
      { serviceLineName: "Mowing", amountCents: 30000 },
      { serviceLineName: "Pressure Washing", amountCents: 45050 },
    ]);
  });

  it("skips a row with no name, phone, or email", () => {
    const mapping = emptyMapping({ name: 0, phone: 1, email: 2 });
    const result = convertRow(["", "", ""], mapping);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/no name/i);
  });
});
