// Find the header row of a sheet without assuming it is row 1. Exports and
// homemade sheets put titles, dates and blank lines above the header, and
// some use a two-row header ("Client" over "Name" and "Phone"). Each
// candidate row is scored on text share, digit-free share, uniqueness, width
// and how much the column types change below it.

import type { CellRange } from "@/lib/import/read-workbook";
import { isTexty, valueKind } from "@/lib/import/value-kind";

export type HeaderDetection = {
  /** Zero-based row index of the (last) header row. */
  headerRow: number;
  /** 1, or 2 when a group row sits above the header row. */
  headerRowCount: 1 | 2;
  /** Joined header text per column, before de-duplication. */
  rawHeaders: string[];
  /** Number of columns the table uses. */
  width: number;
};

const SCAN_ROWS = 20;
const BELOW_ROWS = 6;

const nonEmpty = (row: string[]): string[] => row.filter((c) => c.trim() !== "");

const tableWidth = (matrix: string[][], from: number): number => {
  let width = 0;
  for (let r = from; r < Math.min(matrix.length, from + 15); r++) {
    const row = matrix[r]!;
    for (let c = row.length - 1; c >= 0; c--) {
      if (row[c]!.trim() !== "") {
        width = Math.max(width, c + 1);
        break;
      }
    }
  }
  return width;
};

// Share of this row's labelled columns whose cells below are mostly values
// (numbers, dates, phones, emails, money) rather than labels.
const typeChangeBelow = (matrix: string[][], r: number): number => {
  const row = matrix[r]!;
  let labelled = 0;
  let changed = 0;
  row.forEach((cell, c) => {
    if (!isTexty(cell)) return;
    labelled++;
    const below = matrix
      .slice(r + 1, r + 1 + BELOW_ROWS)
      .map((b) => b[c] ?? "")
      .filter((v) => v.trim() !== "");
    if (below.length === 0) return;
    const typed = below.filter((v) => valueKind(v) !== "text").length;
    if (typed / below.length >= 0.5) changed++;
  });
  return labelled === 0 ? 0 : changed / labelled;
};

/** Score how much a row looks like a header (0..1), or -1 when it cannot be one. */
export function scoreHeaderRow(matrix: string[][], r: number, width: number): number {
  const cells = nonEmpty(matrix[r] ?? []);
  if (cells.length < 2 || width === 0) return -1;
  const textShare = cells.filter(isTexty).length / cells.length;
  if (textShare < 0.6) return -1;
  const digitFree = cells.filter((c) => !/\d/.test(c)).length / cells.length;
  const uniqueness = new Set(cells.map((c) => c.toLowerCase())).size / cells.length;
  const coverage = Math.min(1, cells.length / width);
  const typeChange = typeChangeBelow(matrix, r);
  return 0.25 * textShare + 0.2 * digitFree + 0.2 * uniqueness + 0.2 * coverage + 0.15 * typeChange;
}

const isHeaderLike = (row: string[]): boolean => {
  const cells = nonEmpty(row);
  if (cells.length === 0) return false;
  return cells.every((c) => isTexty(c) && !/\d{3,}/.test(c));
};

const hasHorizontalMerge = (merges: CellRange[], r: number): boolean =>
  merges.some((m) => m.startRow <= r && m.endRow >= r && m.endCol > m.startCol);

// A group row: fewer labels than the row under it, spread over the table
// (not a single title), and merged across columns or gapped like a CSV group row.
const isGroupRowAbove = (matrix: string[][], merges: CellRange[], top: number, header: number): boolean => {
  if (top < 0) return false;
  const topRow = matrix[top]!;
  const topCells = nonEmpty(topRow);
  if (!isHeaderLike(topRow) || topCells.length < 2) return false;
  const distinctTop = new Set(topCells.map((c) => c.toLowerCase())).size;
  if (distinctTop < 2) return false;
  const headerCells = nonEmpty(matrix[header]!);
  const gapped = topRow.slice(0, headerCells.length).some((c) => c.trim() === "");
  return hasHorizontalMerge(merges, top) || (gapped && distinctTop < headerCells.length);
};

const joinHeaders = (top: string[], bottom: string[], width: number): string[] => {
  const out: string[] = [];
  let carry = "";
  for (let c = 0; c < width; c++) {
    const t = (top[c] ?? "").trim();
    // Gapped (unmerged) group labels apply to the columns to their right.
    if (t) carry = t;
    const group = t || carry;
    const b = (bottom[c] ?? "").trim();
    if (!b) out.push(group);
    else if (!group || group.toLowerCase() === b.toLowerCase()) out.push(b);
    else out.push(`${group} ${b}`);
  }
  return out;
};

/** Find the header row (or rows) of a sheet; null when no row looks like one. */
export function detectHeader(matrix: string[][], merges: CellRange[]): HeaderDetection | null {
  let best = -1;
  let bestScore = -1;
  for (let r = 0; r < Math.min(matrix.length, SCAN_ROWS); r++) {
    const width = tableWidth(matrix, r);
    const score = scoreHeaderRow(matrix, r, width);
    // Strictly greater: on a tie the earlier row wins, since headers sit above data.
    if (score > bestScore + 0.02) {
      best = r;
      bestScore = score;
    }
  }
  if (best === -1) return null;

  let headerRow = best;
  let headerRowCount: 1 | 2 = 1;
  if (isGroupRowAbove(matrix, merges, best - 1, best)) {
    headerRowCount = 2;
  } else if (best + 1 < matrix.length && isHeaderLike(matrix[best + 1]!) && isGroupRowAbove(matrix, merges, best, best + 1)) {
    headerRow = best + 1;
    headerRowCount = 2;
  }

  const width = tableWidth(matrix, headerRow);
  const rawHeaders =
    headerRowCount === 2
      ? joinHeaders(matrix[headerRow - 1]!, matrix[headerRow]!, width)
      : Array.from({ length: width }, (_, c) => (matrix[headerRow]![c] ?? "").trim());
  return { headerRow, headerRowCount, rawHeaders, width };
}

const columnLetter = (index: number): string => {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/**
 * Make headers unique. Blank headers become "Column C". A repeated header
 * keeps its first copy and the later copies get their position: two
 * "Street" columns become "Street" and "Street [2]".
 */
export function dedupeHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    const base = h.trim() || `Column ${columnLetter(i)}`;
    const key = base.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? base : `${base} [${n}]`;
  });
}
