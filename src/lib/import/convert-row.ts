// Deterministic row converters for customer-spreadsheet import. The LLM maps
// COLUMNS to canonical fields (see map-columns.ts); these functions convert the
// raw cell VALUES. Money and phones never pass through the LLM; correctness
// lives here.

import { tryNormalizePhone, normalizeEmail } from "@/lib/identity/normalize";
import type { ColumnMapping } from "@/lib/import/map-columns";

export type ConvertedCustomer = {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  notes: string | null;
  firstJobDate: string | null; // ISO date (YYYY-MM-DD)
  lastJobDate: string | null;
  revenueTotalCents: number;
  // Per-service-line revenue for this row, keyed by the mapped service name.
  revenueByServiceLine: Array<{ serviceLineName: string; amountCents: number }>;
};

export type ConvertedRow =
  | { ok: true; customer: ConvertedCustomer }
  | { ok: false; reason: string };

/** Parse a money string like "$1,234.56" / "1,234" / "1234.5" to integer cents. */
export function parseMoneyToCents(raw: string): number | null {
  if (!raw) return null;
  // Strip currency symbols, thousands separators, spaces; keep digits, dot, minus.
  const cleaned = raw.replace(/[^0-9.\-]/g, "");
  if (cleaned === "" || cleaned === "-" || cleaned === ".") return null;
  const value = Number.parseFloat(cleaned);
  if (!Number.isFinite(value)) return null;
  // Round at the cent boundary to avoid float drift (e.g. 19.99 * 100).
  return Math.round(value * 100);
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

/** Parse common date formats to an ISO date string (YYYY-MM-DD), or null. */
export function parseDateToIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // ISO-ish: YYYY-MM-DD or YYYY/MM/DD
  const iso = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    return buildIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  // US: M/D/YYYY or M-D-YYYY (also 2-digit year)
  const us = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (us) {
    const year = normalizeYear(Number(us[3]));
    return buildIso(year, Number(us[1]), Number(us[2]));
  }

  // Named month: "Jan 5 2024", "January 5, 2024", "5 Jan 2024"
  const named = trimmed.toLowerCase().match(/([a-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (named && MONTHS[named[1]!] !== undefined) {
    return buildIso(Number(named[3]), MONTHS[named[1]!]! + 1, Number(named[2]));
  }
  const namedRev = trimmed.toLowerCase().match(/(\d{1,2})\s+([a-z]+),?\s+(\d{4})/);
  if (namedRev && MONTHS[namedRev[2]!] !== undefined) {
    return buildIso(Number(namedRev[3]), MONTHS[namedRev[2]!]! + 1, Number(namedRev[1]));
  }

  return null;
}

function normalizeYear(year: number): number {
  if (year >= 100) return year;
  // 2-digit year: assume 2000s for <=70, else 1900s.
  return year <= 70 ? 2000 + year : 1900 + year;
}

function buildIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function cell(row: string[], index: number | null | undefined): string {
  if (index === null || index === undefined) return "";
  return (row[index] ?? "").trim();
}

function assembleName(row: string[], mapping: ColumnMapping): string {
  if (mapping.name !== null && mapping.name !== undefined) {
    const full = cell(row, mapping.name);
    if (full) return full;
  }
  const first = cell(row, mapping.firstName);
  const last = cell(row, mapping.lastName);
  return [first, last].filter(Boolean).join(" ").trim();
}

const NOTES_MAX = 1000;

/** Convert one raw row into a canonical customer, or skip it with a reason. */
export function convertRow(row: string[], mapping: ColumnMapping): ConvertedRow {
  const name = assembleName(row, mapping);
  const phoneRaw = cell(row, mapping.phone);
  const emailRaw = cell(row, mapping.email);

  const phone = phoneRaw ? tryNormalizePhone(phoneRaw) : null;
  let email: string | null = null;
  if (emailRaw) {
    try {
      email = normalizeEmail(emailRaw);
    } catch {
      email = null;
    }
  }

  // A row with no usable identity is not importable.
  if (!name && !phone && !email) {
    return { ok: false, reason: "no name, phone, or email" };
  }
  if (!name) {
    return { ok: false, reason: "missing customer name" };
  }

  const revenueByServiceLine: ConvertedCustomer["revenueByServiceLine"] = [];
  for (const col of mapping.revenueByServiceLine ?? []) {
    const amountCents = parseMoneyToCents(cell(row, col.columnIndex));
    if (amountCents && amountCents > 0) {
      revenueByServiceLine.push({ serviceLineName: col.serviceLineName, amountCents });
    }
  }

  const mappedTotal = parseMoneyToCents(cell(row, mapping.revenueTotal));
  const serviceLineSum = revenueByServiceLine.reduce((s, r) => s + r.amountCents, 0);
  // Prefer an explicit total column; otherwise sum the service lines.
  const revenueTotalCents = mappedTotal ?? serviceLineSum;

  const notesRaw = cell(row, mapping.notes);
  const notes = notesRaw ? notesRaw.slice(0, NOTES_MAX) : null;

  return {
    ok: true,
    customer: {
      name,
      phone,
      email,
      address: cell(row, mapping.address) || null,
      city: cell(row, mapping.city) || null,
      state: cell(row, mapping.state) || null,
      zip: cell(row, mapping.zip) || null,
      notes,
      firstJobDate: parseDateToIso(cell(row, mapping.firstJobDate)),
      lastJobDate: parseDateToIso(cell(row, mapping.lastJobDate)),
      revenueTotalCents,
      revenueByServiceLine,
    },
  };
}
