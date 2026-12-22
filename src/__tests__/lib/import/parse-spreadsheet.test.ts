import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";

import { parseSpreadsheet } from "@/lib/import/parse-spreadsheet";

function csvBuffer(rows: string[][]): Buffer {
  const csv = rows.map((r) => r.map((c) => `"${c}"`).join(",")).join("\n");
  return Buffer.from(csv, "utf8");
}

function xlsxBuffer(rows: (string | number)[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("parseSpreadsheet", () => {
  it("parses a CSV into headers + trimmed rows, dropping blank rows", () => {
    const buf = csvBuffer([
      ["Name", "Phone", "Total"],
      ["Karen", "404-555-1234", "$1,200"],
      ["", "", ""],
      ["Bob", "404-555-9999", "$800"],
    ]);
    const result = parseSpreadsheet(buf, "customers.csv");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.headers).toEqual(["Name", "Phone", "Total"]);
    expect(result.data.rows).toHaveLength(2);
    expect(result.data.rows[0]).toEqual(["Karen", "404-555-1234", "$1,200"]);
  });

  it("parses an xlsx workbook", () => {
    const buf = xlsxBuffer([
      ["Customer", "Amount"],
      ["Alice", 500],
    ]);
    const result = parseSpreadsheet(buf, "customers.xlsx");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.headers).toEqual(["Customer", "Amount"]);
    expect(result.data.rows[0]?.[0]).toBe("Alice");
  });

  it("errors on an empty file", () => {
    const result = parseSpreadsheet(Buffer.from(""), "empty.csv");
    expect(result.ok).toBe(false);
  });

  it("parses xlsx from extension-less URL when bytes are ZIP/OOXML", () => {
    const buf = xlsxBuffer([
      ["Customer ID", "Name", "Phone"],
      ["1", "Alice", "404-555-0001"],
    ]);
    // Signed CDN URLs often lose the original filename; only the bytes remain.
    const result = parseSpreadsheet(
      buf,
      "https://cdn.example.com/assistant-uploads/t/123-Customers?token=abc",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.headers).toEqual(["Customer ID", "Name", "Phone"]);
    expect(result.data.rows[0]).toEqual(["1", "Alice", "404-555-0001"]);
  });

  it("parses xlsx when MIME-ish name is generic octet-stream label", () => {
    const buf = xlsxBuffer([
      ["Name", "Email"],
      ["Bob", "bob@example.com"],
    ]);
    const result = parseSpreadsheet(buf, "application/octet-stream");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.headers).toEqual(["Name", "Email"]);
  });
});
