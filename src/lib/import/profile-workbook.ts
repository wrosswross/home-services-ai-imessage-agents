// Profile every sheet of an import file with no model: where the header is,
// what each column holds (fill rate, distinct values, value shapes, date
// order evidence, parser hit rates) and eight sample rows. The plan step
// reads these profiles, never the raw file.

import { dedupeHeaders, detectHeader } from "@/lib/import/detect-header";
import { IMPORT_MAX_BYTES_PER_FILE, IMPORT_MAX_ROWS_PER_SHEET } from "@/lib/import/limits";
import {
  dateEvidence,
  inferDateOrder,
  parseBool,
  parseDate,
  parseEmails,
  parseMoney,
  parsePhones,
  type DateEvidence,
} from "@/lib/import/parse-values";
import { readWorkbook, routeImportFile, type FileFormat } from "@/lib/import/read-workbook";
import { valueShape } from "@/lib/import/value-kind";

export const SAMPLE_ROW_COUNT = 8;
// Low-cardinality columns list their values so a status_map can be checked
// against every value the column holds.
const DISTINCT_VALUES_MAX = 20;

export type ParserHits = { phone: number; email: number; money: number; date: number; bool: number };

export type ColumnProfile = {
  index: number;
  header: string;
  fillRate: number;
  distinctCount: number;
  /** Up to five most common value shapes with their counts. */
  shapes: Array<{ shape: string; count: number }>;
  dateEvidence: DateEvidence;
  dateOrder: ReturnType<typeof inferDateOrder>;
  /** Share of non-empty cells each parser accepts. */
  hits: ParserHits;
  /** Every distinct value when there are few of them, else null. */
  distinctValues: string[] | null;
  maxLength: number;
};

export type SheetProfile = {
  sheetName: string;
  /** Zero-based row index of the header row; null when the sheet has no table. */
  headerRow: number | null;
  headerRowCount: 1 | 2;
  headers: string[];
  rawHeaders: string[];
  dataRowCount: number;
  /** Zero-based sheet rows dropped as totals ("Total", "Grand total"). */
  totalRows: number[];
  /** Zero-based sheet rows dropped because they repeat the header. */
  repeatedHeaderRows: number[];
  mergedRanges: number;
  columns: ColumnProfile[];
  /** First data rows, unmasked. Mask before any of it reaches a model. */
  sampleRows: string[][];
  /** Data rows with their zero-based sheet row index, for transforms and verify. */
  rows: Array<{ sheetRow: number; cells: string[] }>;
};

export type FileProfile = {
  fileName: string;
  format: FileFormat;
  sheets: SheetProfile[];
};

export type ProfileFileResult =
  | { ok: true; route: "spreadsheet"; profile: FileProfile }
  | { ok: true; route: "customer_extract"; kind: "pdf" | "image" | "text" }
  | { ok: false; error: string };

const TOTAL_LABEL = /^(?:grand\s+|sub\s*-?)?totals?\b:?|^sum\b:?/i;

const isTotalRow = (cells: string[]): boolean =>
  cells.filter((c) => c.trim() !== "").slice(0, 3).some((c) => TOTAL_LABEL.test(c.trim()));

const rate = (hit: number, of: number): number => (of === 0 ? 0 : Math.round((hit / of) * 1000) / 1000);

/** Profile one column's values. */
export function profileColumn(index: number, header: string, values: string[]): ColumnProfile {
  const filled = values.map((v) => v.trim()).filter((v) => v !== "");
  const distinct = new Set(filled);
  const shapeCounts = new Map<string, number>();
  let phone = 0, email = 0, money = 0, date = 0, bool = 0, maxLength = 0;
  for (const v of filled) {
    const shape = valueShape(v);
    shapeCounts.set(shape, (shapeCounts.get(shape) ?? 0) + 1);
    if (parsePhones(v).length > 0) phone++;
    if (parseEmails(v).length > 0) email++;
    if (parseMoney(v)) money++;
    if (parseDate(v, "mdy") || parseDate(v, "dmy")) date++;
    if (parseBool(v) !== null) bool++;
    maxLength = Math.max(maxLength, v.length);
  }
  const shapes = [...shapeCounts.entries()]
    .map(([shape, count]) => ({ shape, count }))
    .sort((a, b) => b.count - a.count || a.shape.localeCompare(b.shape))
    .slice(0, 5);
  const ev = dateEvidence(filled);
  return {
    index,
    header,
    fillRate: rate(filled.length, values.length),
    distinctCount: distinct.size,
    shapes,
    dateEvidence: ev,
    dateOrder: inferDateOrder(ev),
    hits: {
      phone: rate(phone, filled.length),
      email: rate(email, filled.length),
      money: rate(money, filled.length),
      date: rate(date, filled.length),
      bool: rate(bool, filled.length),
    },
    distinctValues: distinct.size <= DISTINCT_VALUES_MAX ? [...distinct].sort() : null,
    maxLength,
  };
}

const emptySheet = (sheetName: string): SheetProfile => ({
  sheetName,
  headerRow: null,
  headerRowCount: 1,
  headers: [],
  rawHeaders: [],
  dataRowCount: 0,
  totalRows: [],
  repeatedHeaderRows: [],
  mergedRanges: 0,
  columns: [],
  sampleRows: [],
  rows: [],
});

/** Profile one sheet's matrix (merges already filled). */
export function profileSheet(
  sheetName: string,
  matrix: string[][],
  merges: Parameters<typeof detectHeader>[1],
): SheetProfile {
  const header = detectHeader(matrix, merges);
  if (!header) return { ...emptySheet(sheetName), mergedRanges: merges.length };

  const headers = dedupeHeaders(header.rawHeaders);
  const headerKey = matrix[header.headerRow]!.slice(0, header.width).join("\u0001").toLowerCase();
  const rows: SheetProfile["rows"] = [];
  const totalRows: number[] = [];
  const repeatedHeaderRows: number[] = [];
  for (let r = header.headerRow + 1; r < matrix.length; r++) {
    const cells = matrix[r]!.slice(0, header.width);
    while (cells.length < header.width) cells.push("");
    if (cells.every((c) => c.trim() === "")) continue;
    if (cells.join("\u0001").toLowerCase() === headerKey) {
      repeatedHeaderRows.push(r);
      continue;
    }
    if (isTotalRow(cells)) {
      totalRows.push(r);
      continue;
    }
    rows.push({ sheetRow: r, cells });
  }

  const columns = headers.map((h, c) => profileColumn(c, h, rows.map((row) => row.cells[c] ?? "")));
  return {
    sheetName,
    headerRow: header.headerRow,
    headerRowCount: header.headerRowCount,
    headers,
    rawHeaders: header.rawHeaders,
    dataRowCount: rows.length,
    totalRows,
    repeatedHeaderRows,
    mergedRanges: merges.length,
    columns,
    sampleRows: rows.slice(0, SAMPLE_ROW_COUNT).map((r) => r.cells),
    rows,
  };
}

/** Route a file, then profile every sheet when it is a spreadsheet. */
export function profileFile(bytes: Buffer, fileName: string): ProfileFileResult {
  if (bytes.length === 0) return { ok: false, error: `${fileName} is empty.` };
  if (bytes.length > IMPORT_MAX_BYTES_PER_FILE) {
    return { ok: false, error: `${fileName} is over 25 MB. Our team can import it for you.` };
  }
  const route = routeImportFile(bytes, fileName);
  if (route.route === "customer_extract") return { ok: true, route: "customer_extract", kind: route.kind };
  if (route.route === "unsupported") {
    return { ok: false, error: `I can't read ${fileName}. Send a spreadsheet, a PDF, a photo or a pasted list.` };
  }

  const read = readWorkbook(bytes, route.format);
  if (!read.ok) return read;
  const sheets = read.sheets.map((s) => profileSheet(s.name, s.matrix, s.merges));
  const tooBig = sheets.find((s) => s.dataRowCount > IMPORT_MAX_ROWS_PER_SHEET);
  if (tooBig) {
    return {
      ok: false,
      error: `The "${tooBig.sheetName}" sheet in ${fileName} has ${tooBig.dataRowCount.toLocaleString("en-US")} rows, over the ${IMPORT_MAX_ROWS_PER_SHEET.toLocaleString("en-US")} one sheet can take. Our team can import it for you.`,
    };
  }
  return { ok: true, route: "spreadsheet", profile: { fileName, format: read.format, sheets } };
}
