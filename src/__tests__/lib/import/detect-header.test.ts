import { describe, it, expect } from "vitest";

import { dedupeHeaders, detectHeader } from "@/lib/import/detect-header";

describe("detectHeader", () => {
  it("finds a header under title rows", () => {
    const m = [
      ["Acme Lawn", "", ""],
      ["Printed 1/5/2025", "", ""],
      ["", "", ""],
      ["Name", "Phone", "Amount"],
      ["Al Green", "404-555-0100", "$45.00"],
      ["Bo Hill", "404-555-0101", "$60.00"],
    ];
    expect(detectHeader(m, [])).toMatchObject({ headerRow: 3, headerRowCount: 1, rawHeaders: ["Name", "Phone", "Amount"] });
  });

  it("prefers the header over all-text data rows", () => {
    const m = [
      ["Name", "City", "State"],
      ["Al Green", "Atlanta", "GA"],
      ["Bo Hill", "Decatur", "GA"],
    ];
    expect(detectHeader(m, [])?.headerRow).toBe(0);
  });

  it("joins a gapped two-row header from a CSV", () => {
    const m = [
      ["Customer", "", "Last visit", ""],
      ["Name", "Phone", "Date", "Amount"],
      ["Al Green", "404-555-0100", "3/4/25", "$45.00"],
      ["Bo Hill", "404-555-0101", "3/14/25", "$60.00"],
    ];
    const h = detectHeader(m, []);
    expect(h).toMatchObject({ headerRow: 1, headerRowCount: 2 });
    expect(h?.rawHeaders).toEqual(["Customer Name", "Customer Phone", "Last visit Date", "Last visit Amount"]);
  });

  it("returns null for a sheet with no table", () => {
    expect(detectHeader([["Remember to buy blades"], ["Rita pays late"]], [])).toBeNull();
  });
});

describe("dedupeHeaders", () => {
  it("suffixes repeats by position and names blanks by column letter", () => {
    expect(dedupeHeaders(["Street", "City", "Street", "", "street"])).toEqual([
      "Street",
      "City",
      "Street [2]",
      "Column D",
      "street [3]",
    ]);
  });
});
