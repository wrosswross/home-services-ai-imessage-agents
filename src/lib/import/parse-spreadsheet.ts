// Deterministic spreadsheet parser (server-side). Accepts .xlsx/.xls/.csv and
// normalizes the first sheet to { headers, rows } of trimmed strings. Google
// Sheets exports arrive as one of these formats.

import * as XLSX from "xlsx";

import { IMPORT_MAX_BYTES_PER_FILE } from "@/lib/import/limits";

// The legacy chat import commits every row in one 60-second transaction, so
// its row cap stays at 2,000 until it moves onto the chunked general import
//. Only the download size is raised now.
export const MAX_ROWS = 2000;
export const MAX_BYTES = IMPORT_MAX_BYTES_PER_FILE;

export type ParsedSpreadsheet = {
  headers: string[];
  rows: string[][];
};

export type ParseResult =
  | { ok: true; data: ParsedSpreadsheet }
  | { ok: false; error: string };

type BookTypeHint = "xlsx" | "xls" | "csv" | undefined;

function looksLikeZip(bytes: Buffer): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

function looksLikeOle(bytes: Buffer): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

/** Infer sheet format from magic bytes first, then filename/URL extension. */
export function inferSpreadsheetBookType(bytes: Buffer, filename: string): BookTypeHint {
  if (looksLikeZip(bytes)) return "xlsx";
  if (looksLikeOle(bytes)) return "xls";

  let path = filename;
  try {
    path = new URL(filename).pathname;
  } catch {
    // filename may be a bare path or display name
  }
  const lower = path.toLowerCase();
  if (lower.endsWith(".csv") || lower.includes(".csv?")) return "csv";
  if (lower.endsWith(".xlsx") || lower.includes(".xlsx?")) return "xlsx";
  if (lower.endsWith(".xls") || lower.includes(".xls?")) return "xls";
  return undefined;
}

export function parseSpreadsheet(bytes: Buffer, filename: string): ParseResult {
  if (bytes.length === 0) {
    return { ok: false, error: "That file is empty." };
  }
  if (bytes.length > MAX_BYTES) {
    return {
      ok: false,
      error: "That file is larger than 25 MB. Please split it or remove extra columns and try again.",
    };
  }

  const bookType = inferSpreadsheetBookType(bytes, filename);

  let workbook: XLSX.WorkBook;
  try {
    // `cellText` + `raw: false` make xlsx return formatted display strings
    // (dates as text, numbers as shown) instead of raw serials.
    // Magic-byte bookType helps when the signed URL has no .xlsx suffix
    // (common after iOS uploads that omitted the original filename).
    workbook = XLSX.read(bytes, {
      type: "buffer",
      cellText: true,
      cellDates: true,
      ...(bookType ? { bookType } : {}),
    });
  } catch {
    return { ok: false, error: "I couldn't read that file. Is it a valid .xlsx or .csv." };
  }

  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    return { ok: false, error: "That file has no sheets." };
  }
  const sheet = workbook.Sheets[sheetName]!;

  // header: 1 → array-of-arrays; defval "" so ragged rows stay aligned.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    blankrows: false,
    raw: false,
  });

  if (matrix.length === 0) {
    return { ok: false, error: "That sheet has no rows." };
  }

  const headers = (matrix[0] ?? []).map((h) => String(h ?? "").trim());
  const dataRows = matrix.slice(1).map((row) => row.map((c) => String(c ?? "").trim()));

  // Drop fully-empty rows that survived blankrows filtering.
  const rows = dataRows.filter((r) => r.some((c) => c !== ""));

  if (rows.length === 0) {
    return { ok: false, error: "That sheet has headers but no data rows." };
  }
  if (rows.length > MAX_ROWS) {
    return {
      ok: false,
      error: `That sheet has ${rows.length} rows, over the ${MAX_ROWS}-row limit. Please split it into smaller files.`,
    };
  }

  return { ok: true, data: { headers, rows } };
}
