import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";

import { loadImportFixtures } from "@/__tests__/helpers/import-fixtures";
import { IMPORT_MAX_ROWS_PER_SHEET } from "@/lib/import/limits";
import { profileFile, type ColumnProfile, type SheetProfile } from "@/lib/import/profile-workbook";

type ExpectedColumn = {
  fillRate?: number;
  topShape?: string;
  shapesInclude?: string[];
  dateOrder?: string;
  dateEvidence?: Record<string, number>;
  distinctValues?: string[];
  minHits?: Partial<ColumnProfile["hits"]>;
  maxHits?: Partial<ColumnProfile["hits"]>;
};

type ExpectedSheet = Partial<Pick<SheetProfile, "sheetName" | "headerRow" | "headerRowCount" | "headers" | "rawHeaders" | "dataRowCount" | "totalRows" | "mergedRanges">> & {
  columns: Record<string, ExpectedColumn>;
};

const checkColumn = (where: string, col: ColumnProfile | undefined, want: ExpectedColumn) => {
  expect(col, `${where} missing`).toBeDefined();
  if (!col) return;
  if (want.fillRate !== undefined) expect(col.fillRate, `${where} fillRate`).toBe(want.fillRate);
  if (want.topShape !== undefined) expect(col.shapes[0]?.shape, `${where} top shape`).toBe(want.topShape);
  for (const shape of want.shapesInclude ?? []) {
    expect(col.shapes.map((s) => s.shape), `${where} shapes`).toContain(shape);
  }
  if (want.dateOrder !== undefined) expect(col.dateOrder, `${where} date order`).toBe(want.dateOrder);
  if (want.dateEvidence) expect(col.dateEvidence, `${where} date evidence`).toMatchObject(want.dateEvidence);
  if (want.distinctValues) expect(col.distinctValues, `${where} distinct values`).toEqual(want.distinctValues);
  for (const [k, v] of Object.entries(want.minHits ?? {})) {
    expect(col.hits[k as keyof ColumnProfile["hits"]], `${where} ${k} hits`).toBeGreaterThanOrEqual(v!);
  }
  for (const [k, v] of Object.entries(want.maxHits ?? {})) {
    expect(col.hits[k as keyof ColumnProfile["hits"]], `${where} ${k} hits`).toBeLessThanOrEqual(v!);
  }
};

describe("profileFile on every fixture (golden expected.json)", () => {
  for (const fixture of loadImportFixtures()) {
    describe(fixture.name, () => {
      for (const file of fixture.files) {
        it(`${file.name} profiles to its golden output`, () => {
          const want = fixture.expected.files[file.name] as Record<string, unknown> | undefined;
          expect(want, `expected.json has no entry for ${file.name}`).toBeDefined();
          const result = profileFile(file.bytes, file.name);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(result.route).toBe(want!.route);
          if (result.route === "customer_extract") {
            expect(result.kind).toBe(want!.kind);
            return;
          }
          expect(result.profile.format).toBe(want!.format);
          const wantSheets = want!.sheets as ExpectedSheet[];
          expect(result.profile.sheets.map((s) => s.sheetName)).toEqual(wantSheets.map((s) => s.sheetName));
          wantSheets.forEach((ws, i) => {
            const got = result.profile.sheets[i]!;
            const { columns, ...fields } = ws;
            expect(got).toMatchObject(fields);
            for (const [header, wc] of Object.entries(columns)) {
              checkColumn(`${file.name}[${got.sheetName}].${header}`, got.columns.find((c) => c.header === header), wc);
            }
          });
        });
      }
    });
  }
});

describe("profileFile details", () => {
  it("drops the BOM from the first header", () => {
    const bytes = Buffer.from("﻿Name,Phone\nAl,404-555-0100\n", "utf8");
    const result = profileFile(bytes, "x.csv");
    if (!result.ok || result.route !== "spreadsheet") throw new Error("expected a spreadsheet");
    expect(result.profile.sheets[0]!.headers).toEqual(["Name", "Phone"]);
  });

  it("keeps 04/03/2025 as text in a CSV (no month-first coercion)", () => {
    const bytes = Buffer.from("Name,Date\nAl,04/03/2025\nBo,13/03/2025\n", "utf8");
    const result = profileFile(bytes, "x.csv");
    if (!result.ok || result.route !== "spreadsheet") throw new Error("expected a spreadsheet");
    expect(result.profile.sheets[0]!.rows[0]!.cells[1]).toBe("04/03/2025");
    expect(result.profile.sheets[0]!.columns[1]!.dateOrder).toBe("dmy");
  });

  it("reads semicolon and tab separated files", () => {
    const semi = profileFile(Buffer.from("Name;Phone\nAl;404-555-0100\n"), "x.csv");
    const tab = profileFile(Buffer.from("Name\tPhone\nAl\t404-555-0100\n"), "x.tsv");
    for (const r of [semi, tab]) {
      if (!r.ok || r.route !== "spreadsheet") throw new Error("expected a spreadsheet");
      expect(r.profile.sheets[0]!.headers).toEqual(["Name", "Phone"]);
    }
  });

  it("skips repeated header rows inside the data", () => {
    const bytes = Buffer.from("Name,Phone\nAl,404-555-0100\nName,Phone\nBo,404-555-0101\n");
    const r = profileFile(bytes, "x.csv");
    if (!r.ok || r.route !== "spreadsheet") throw new Error("expected a spreadsheet");
    expect(r.profile.sheets[0]!.dataRowCount).toBe(2);
    expect(r.profile.sheets[0]!.repeatedHeaderRows).toEqual([2]);
  });

  it("keeps eight sample rows", () => {
    const lines = ["Name,Amount", ...Array.from({ length: 20 }, (_, i) => `Person ${i},$${i}.00`)];
    const r = profileFile(Buffer.from(lines.join("\n")), "x.csv");
    if (!r.ok || r.route !== "spreadsheet") throw new Error("expected a spreadsheet");
    expect(r.profile.sheets[0]!.sampleRows).toHaveLength(8);
    expect(r.profile.sheets[0]!.dataRowCount).toBe(20);
  });

  it("accepts a sheet over the old 2,000-row cap and rejects one over the new per-sheet cap", () => {
    const ok = profileFile(Buffer.from(["Name,Amount", ...Array.from({ length: 3000 }, (_, i) => `P${i},$5`)].join("\n")), "x.csv");
    expect(ok.ok).toBe(true);

    const ws = XLSX.utils.aoa_to_sheet([["Name", "Amount"], ...Array.from({ length: IMPORT_MAX_ROWS_PER_SHEET + 1 }, (_, i) => [`P${i}`, 5])]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Big");
    const big = profileFile(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer, "big.xlsx");
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.error).toMatch(/over the 20,000/);
  });

  it("rejects empty and unknown files", () => {
    expect(profileFile(Buffer.alloc(0), "x.csv").ok).toBe(false);
    expect(profileFile(Buffer.from("hello"), "x.docx").ok).toBe(false);
  });
});
