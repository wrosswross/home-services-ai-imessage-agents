// Deterministic cell parsers for the general import. The model only ever
// picks a column and names a transform; every phone, email, money amount and
// date that lands in the database comes out of these functions. The profiler
// uses the same parsers for its hit rates, so "phones parse at 80%" means the
// exact code that will write the value accepted it.

import { normalizeEmail, tryNormalizePhone } from "@/lib/identity/normalize";

export type DateOrder = "mdy" | "dmy" | "ymd";

// Excel day 1 is 1900-01-01 with the fake 1900-02-29, so serial 60 is skipped
// by anchoring on 1899-12-30. Serials outside 1990..2099 are not plausible
// service dates and are more likely ZIP codes, ids or amounts.
const SERIAL_MIN = 32_874;
const SERIAL_MAX = 73_050;
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const pad = (n: number): string => String(n).padStart(2, "0");

const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

const fullYear = (year: number): number => (year >= 100 ? year : year <= 70 ? 2000 + year : 1900 + year);

/** Build YYYY-MM-DD, or null when the parts are not a real calendar date. */
export function isoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Excel serial day number to YYYY-MM-DD (time of day dropped). */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < SERIAL_MIN || serial > SERIAL_MAX) return null;
  const d = new Date(EXCEL_EPOCH_MS + Math.floor(serial) * 86_400_000);
  return isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

const NUMERIC_DATE = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?)?$/i;
const SERIAL = /^\d{5}(?:\.\d+)?$/;
const NAMED_MDY = /^(?:[a-z]+,?\s+)?([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i;
const NAMED_DMY = /^(?:[a-z]+,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?,?\s+(\d{4})$/i;

/**
 * Parse a date cell. `order` settles 3/4/25; ISO, named-month and serial
 * dates parse the same under every order. Returns YYYY-MM-DD or null.
 */
export function parseDate(raw: string, order: DateOrder): string | null {
  const s = raw.trim();
  if (!s) return null;

  if (SERIAL.test(s)) return excelSerialToIso(Number(s));

  const numeric = s.match(NUMERIC_DATE);
  if (numeric) {
    const [a, b, c] = [numeric[1]!, numeric[2]!, numeric[3]!];
    if (a.length === 4) return isoDate(Number(a), Number(b), Number(c));
    if (c.length === 3 || c.length > 4) return null;
    const year = fullYear(Number(c));
    if (order === "dmy") return isoDate(year, Number(b), Number(a));
    // ymd with a short first part is not a ymd date; month-first is the US default.
    return isoDate(year, Number(a), Number(b));
  }

  const mdy = s.match(NAMED_MDY);
  if (mdy && MONTHS[mdy[1]!.toLowerCase()]) {
    return isoDate(Number(mdy[3]), MONTHS[mdy[1]!.toLowerCase()]!, Number(mdy[2]));
  }
  const dmy = s.match(NAMED_DMY);
  if (dmy && MONTHS[dmy[2]!.toLowerCase()]) {
    return isoDate(Number(dmy[3]), MONTHS[dmy[2]!.toLowerCase()]!, Number(dmy[1]));
  }
  return null;
}

export type DateEvidence = {
  /** Slash dates like 3/4/25 seen. */
  numeric: number;
  /** Of those, how many had a first part over 12 (proves day-first). */
  firstPartOver12: number;
  /** Of those, how many had a second part over 12 (proves month-first). */
  secondPartOver12: number;
  iso: number;
  serial: number;
  named: number;
};

/** Collect order evidence for one date column. */
export function dateEvidence(values: string[]): DateEvidence {
  const ev: DateEvidence = { numeric: 0, firstPartOver12: 0, secondPartOver12: 0, iso: 0, serial: 0, named: 0 };
  for (const raw of values) {
    const s = raw.trim();
    if (!s) continue;
    if (SERIAL.test(s)) {
      if (excelSerialToIso(Number(s))) ev.serial++;
      continue;
    }
    const m = s.match(NUMERIC_DATE);
    if (m) {
      if (m[1]!.length === 4) {
        ev.iso++;
        continue;
      }
      ev.numeric++;
      if (Number(m[1]) > 12) ev.firstPartOver12++;
      if (Number(m[2]) > 12) ev.secondPartOver12++;
      continue;
    }
    if (parseDate(s, "mdy")) ev.named++;
  }
  return ev;
}

/** What the evidence says about day/month order. */
export function inferDateOrder(ev: DateEvidence): "mdy" | "dmy" | "ambiguous" | "conflict" | "none" {
  if (ev.numeric === 0) return "none";
  if (ev.firstPartOver12 > 0 && ev.secondPartOver12 > 0) return "conflict";
  if (ev.firstPartOver12 > 0) return "dmy";
  if (ev.secondPartOver12 > 0) return "mdy";
  return "ambiguous";
}

export type ParsedMoney = { cents: number; note: string | null };

// Only payment words may trail an amount ("45 cash"); "2 weeks" is not money.
const MONEY = /^\(?\s*(-)?\s*\(?\s*(?:US)?\$?\s*(-)?\s*(\d{1,3}(?:,\d{3})+|\d+)?(\.\d{1,2})?\s*\)?\s*(?:USD)?\s*(cash|check|cheque|chk|card|cc|credit|debit|venmo|zelle|paypal|cashapp|cash app|ach|tip|paid|refund|refunded)?\.?$/i;

/**
 * "$1,234.56", "1234.5", "(45.00)" (negative), "-$45", "45 cash" (45 with a
 * "cash" note). Returns integer cents, or null when the cell is not money.
 */
export function parseMoney(raw: string): ParsedMoney | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(MONEY);
  if (!m) return null;
  const whole = m[3];
  const frac = m[4];
  if (!whole && !frac) return null;
  const parenthesised = s.startsWith("(") && s.includes(")");
  const negative = parenthesised || m[1] === "-" || m[2] === "-";
  const dollars = Number((whole ?? "0").replace(/,/g, ""));
  const cents = frac ? Math.round(Number(`0${frac}`) * 100) : 0;
  const total = dollars * 100 + cents;
  if (!Number.isSafeInteger(total)) return null;
  const note = m[5]?.trim() || null;
  return { cents: negative ? -total : total, note };
}

// Separators people put between two numbers in one cell.
const PHONE_SPLIT = /\s*(?:\/|;|,|\||\bor\b|&|\n)\s*/i;
const PHONE_LABEL = /^(?:cell|mobile|mob|home|work|office|main|tel|ph|phone|c|h|w|m)\s*[:.-]?\s*/i;
const EXTENSION = /\s*(?:x|ext\.?|extension)\s*\d+\s*$/i;

/** Every phone number in a cell, normalized to E.164, in the order written. */
export function parsePhones(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(PHONE_SPLIT)) {
    const cleaned = part.replace(PHONE_LABEL, "").replace(EXTENSION, "").replace(/\s*\([a-z]+\)\s*$/i, "").trim();
    if (!cleaned) continue;
    const digits = cleaned.replace(/\D/g, "");
    // Reject digit runs that cannot be a phone; tryNormalizePhone alone would
    // accept a 7-digit amount like "1234567".
    if (digits.length < 10 || digits.length > 15) continue;
    if (/[a-z]{2,}/i.test(cleaned)) continue;
    const phone = tryNormalizePhone(cleaned);
    if (phone && !out.includes(phone)) out.push(phone);
  }
  return out;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** Every email in a cell (comma, semicolon or space separated), normalized. */
export function parseEmails(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const candidate = part.replace(/^[<(]+|[>).]+$/g, "");
    if (!EMAIL_SHAPE.test(candidate)) continue;
    try {
      const email = normalizeEmail(candidate);
      if (!out.includes(email)) out.push(email);
    } catch {
      // not an email; skip
    }
  }
  return out;
}

const TRUE_WORDS = new Set(["yes", "y", "true", "t", "x", "1", "done", "completed", "complete", "✓", "✔"]);
const FALSE_WORDS = new Set(["no", "n", "false", "f", "0", "not completed", "incomplete"]);

/** Yes/no style cell, or null when it is neither. */
export function parseBool(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (TRUE_WORDS.has(s)) return true;
  if (FALSE_WORDS.has(s)) return false;
  return null;
}
