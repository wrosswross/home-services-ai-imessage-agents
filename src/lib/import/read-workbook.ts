// Read any spreadsheet-like file into one string matrix per sheet, keeping
// every sheet, every row position and the merged-cell ranges. Header
// detection and profiling work on this; nothing here guesses structure.

import * as XLSX from "xlsx";

import { inferSpreadsheetBookType } from "@/lib/import/parse-spreadsheet";
import { isoDate } from "@/lib/import/parse-values";

export type FileFormat = "csv" | "tsv" | "xlsx" | "xls";

/** Which pipeline a file goes to: profiled as a table, or read by the model. */
export type ImportFileRoute =
  | { route: "spreadsheet"; format: FileFormat }
  | { route: "customer_extract"; kind: "pdf" | "image" | "text" }
  | { route: "unsupported" };

export type CellRange = { startRow: number; endRow: number; startCol: number; endCol: number };

export type RawSheet = {
  name: string;
  /** Row-major cells, trimmed strings, merged ranges already filled. */
  matrix: string[][];
  merges: CellRange[];
};

export type ReadWorkbookResult =
  | { ok: true; format: FileFormat; sheets: RawSheet[] }
  | { ok: false; error: string };

const extensionOf = (filename: string): string => {
  let path = filename;
  try {
    path = new URL(filename).pathname;
  } catch {
    // a bare file name
  }
  const dot = path.lastIndexOf(".");
  return dot === -1 ? "" : path.slice(dot + 1).toLowerCase();
};

/** Decide where a file goes from its magic bytes, then its extension. */
export function routeImportFile(bytes: Buffer, filename: string): ImportFileRoute {
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return { route: "customer_extract", kind: "pdf" };
  const ext = extensionOf(filename);
  if (["png", "jpg", "jpeg", "heic", "webp", "gif"].includes(ext)) return { route: "customer_extract", kind: "image" };
  const book = inferSpreadsheetBookType(bytes, filename);
  if (book === "xlsx" || book === "xls") return { route: "spreadsheet", format: book };
  if (ext === "tsv") return { route: "spreadsheet", format: "tsv" };
  if (book === "csv") return { route: "spreadsheet", format: "csv" };
  if (ext === "txt" || ext === "" || ext === "md") return { route: "customer_extract", kind: "text" };
  return { route: "unsupported" };
}

// Excel stores dates as serial numbers with a date format. Reading the serial
// and its format gives the true calendar date, so 3/4/25 written by Excel is
// never ambiguous. Text that merely looks like a date stays text.
const cellText = (cell: XLSX.CellObject | undefined): string => {
  if (!cell || cell.v === undefined || cell.v === null) return "";
  if (cell.t === "n" && typeof cell.v === "number" && cell.z && XLSX.SSF.is_date(cell.z)) {
    const parts = XLSX.SSF.parse_date_code(cell.v);
    if (parts) return isoDate(parts.y, parts.m, parts.d) ?? String(cell.w ?? cell.v);
  }
  if (cell.t === "d" && cell.v instanceof Date) {
    const d = cell.v;
    return isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) ?? "";
  }
  if (cell.t === "b") return cell.v ? "TRUE" : "FALSE";
  if (cell.t === "n") return String(cell.v);
  return String(cell.w ?? cell.v).trim();
};

const sheetMatrix = (sheet: XLSX.WorkSheet): { matrix: string[][]; merges: CellRange[] } => {
  const ref = sheet["!ref"];
  if (!ref) return { matrix: [], merges: [] };
  const range = XLSX.utils.decode_range(ref);
  const matrix: string[][] = [];
  // Rows and columns are counted from A1 so merge ranges and reported header
  // rows match what the owner sees in Excel.
  for (let r = 0; r <= range.e.r; r++) {
    const row: string[] = [];
    for (let c = 0; c <= range.e.c; c++) {
      row.push(r < range.s.r || c < range.s.c ? "" : cellText(sheet[XLSX.utils.encode_cell({ r, c })]));
    }
    matrix.push(row);
  }
  const merges: CellRange[] = (sheet["!merges"] ?? []).map((m) => ({
    startRow: m.s.r,
    endRow: m.e.r,
    startCol: m.s.c,
    endCol: m.e.c,
  }));
  for (const m of merges) {
    const value = matrix[m.startRow]?.[m.startCol] ?? "";
    for (let r = m.startRow; r <= m.endRow; r++) {
      for (let c = m.startCol; c <= m.endCol; c++) {
        if (matrix[r] && c < matrix[r]!.length) matrix[r]![c] = value;
      }
    }
  }
  return { matrix, merges };
};

const detectDelimiter = (text: string): string => {
  const firstLines = text.split(/\r?\n/, 5).join("\n");
  const count = (ch: string) => firstLines.split(ch).length - 1;
  const counts: Array<[string, number]> = [[",", count(",")], ["\t", count("\t")], [";", count(";")]];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]![1] > 0 ? counts[0]![0] : ",";
};

/** Read every sheet of a csv, tsv, xlsx or xls file. */
export function readWorkbook(bytes: Buffer, format: FileFormat): ReadWorkbookResult {
  let workbook: XLSX.WorkBook;
  try {
    if (format === "csv" || format === "tsv") {
      // Decode ourselves so a UTF-8 BOM never ends up in the first header,
      // and read raw so SheetJS does not turn 04/03/2025 into a month-first date.
      const text = bytes.toString("utf8").replace(/^﻿/, "");
      workbook = XLSX.read(text, { type: "string", raw: true, FS: format === "tsv" ? "\t" : detectDelimiter(text) });
    } else {
      workbook = XLSX.read(bytes, { type: "buffer", cellNF: true, cellDates: false });
    }
  } catch {
    return { ok: false, error: "I couldn't read that file. Is it a spreadsheet (.xlsx, .xls or .csv)?" };
  }
  const sheets = workbook.SheetNames.map((name) => ({ name, ...sheetMatrix(workbook.Sheets[name]!) }));
  return { ok: true, format, sheets };
}
