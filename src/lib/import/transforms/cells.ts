// Parsers for cells that pack several facts: line items, payment history and
// recurrence text. When one of these returns null the row goes to the Haiku
// fallback (extract-free-text.ts), never to a guess.

import { parseDate, parseMoney, type DateOrder } from "@/lib/import/parse-values";

export type LineItem = { name: string; quantity: number | null; amountCents: number | null };

const ITEM = /^(.*?)(?:\s+x\s*(\d+(?:\.\d+)?))?(?:\s+(-?\$?\s?[\d,]+\.\d{2}))?$/i;

/** "House wash x1 $350.00; Gutter clean x1 $120.00" or "Leaf removal; Bed edging". */
export function lineItemsCell(raw: string): LineItem[] | null {
  const s = raw.trim();
  if (!s) return null;
  // Commas split items only when no amounts are present, since the comma in
  // "$1,200.00" is not a separator. "Mow, edge, blow" becomes three items.
  const pieces = /[;\n]/.test(s) ? s.split(/\s*[;\n]\s*/) : /\$|\d\.\d{2}/.test(s) ? [s] : s.split(/\s*,\s*/);
  const items: LineItem[] = [];
  for (const piece of pieces) {
    if (!piece) continue;
    const m = piece.match(ITEM);
    const name = m?.[1]?.trim() ?? "";
    if (!m || !/[a-z]/i.test(name)) return null;
    // "Mow + edge 45": a bare trailing number may be an amount; let Haiku read it.
    if (/\s\d+(?:\.\d+)?$/.test(name)) return null;
    const money = m[3] ? parseMoney(m[3]) : null;
    if (m[3] && !money) return null;
    items.push({ name, quantity: m[2] ? Number(m[2]) : null, amountCents: money ? money.cents : null });
  }
  return items.length > 0 ? items : null;
}

export type PaymentEntry = { date: string | null; method: string | null; amountCents: number };

const METHOD = /\b(card|credit card|debit|check|cheque|cash|ach|bank transfer|venmo|zelle|paypal|cash app|refund|refunded)\b/i;
const AMOUNT = /-?\(?-?\$\s?[\d,]+(?:\.\d{1,2})?\)?|-?\b\d[\d,]*\.\d{2}\b/g;
const DATE_TOKEN = /\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b|\b[A-Za-z]{3,9}\.? \d{1,2},? \d{4}\b/;

/** "04/02/2025 Check $300.00; 04/20/2025 Cash $170.00", read with a date order. */
export function paymentHistoryCell(raw: string, order: DateOrder): PaymentEntry[] | null {
  const s = raw.trim();
  if (!s) return null;
  const entries: PaymentEntry[] = [];
  for (const piece of s.split(/\s*[;\n|]\s*/)) {
    if (!piece) continue;
    const amounts = piece.match(AMOUNT);
    if (!amounts || amounts.length !== 1) return null;
    const money = parseMoney(amounts[0]!.replace(/^-\$/, "-$").replace(/\$-/, "-$"));
    if (!money) return null;
    const dateText = piece.match(DATE_TOKEN)?.[0] ?? null;
    const date = dateText ? parseDate(dateText, order) : null;
    if (dateText && !date) return null;
    const method = piece.match(METHOD)?.[1]?.toLowerCase() ?? null;
    const refund = method === "refund" || method === "refunded";
    entries.push({ date, method, amountCents: refund ? -Math.abs(money.cents) : money.cents });
  }
  return entries.length > 0 ? entries : null;
}

export type Recurrence = {
  unit: "week" | "month";
  interval: number;
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number | null;
  monthDay: number | null;
};

const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, other: 2 };

const count = (token: string): number | null =>
  /^\d+$/.test(token) ? Number(token) : (WORD_NUMBERS[token.toLowerCase()] ?? null);

const weekdayOf = (token: string | undefined): number | null | undefined => {
  if (!token) return null;
  const w = WEEKDAYS[token.toLowerCase().replace(/s$/, "")] ?? WEEKDAYS[token.toLowerCase()];
  return w === undefined ? undefined : w;
};

/** "Every 2 weeks on Tuesday", "Weekly", "Monthly on the 13th". Null when unsure. */
export function recurrenceText(raw: string): Recurrence | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.]$/, "");
  if (!s) return null;

  let m = s.match(/^(?:every week|weekly|once a week)(?: on (\w+))?$/);
  if (m) {
    const weekday = weekdayOf(m[1]);
    return weekday === undefined ? null : { unit: "week", interval: 1, weekday, monthDay: null };
  }
  m = s.match(/^(?:bi-?weekly|every other week)(?: on (\w+))?$/);
  if (m) {
    const weekday = weekdayOf(m[1]);
    return weekday === undefined ? null : { unit: "week", interval: 2, weekday, monthDay: null };
  }
  m = s.match(/^every (\w+) weeks?(?: on (\w+))?$/);
  if (m) {
    const interval = count(m[1]!);
    const weekday = weekdayOf(m[2]);
    if (!interval || interval > 12 || weekday === undefined) return null;
    return { unit: "week", interval, weekday, monthDay: null };
  }
  m = s.match(/^(?:every month|monthly|once a month)(?: on the (\d{1,2})(?:st|nd|rd|th)?)?$/);
  if (m) {
    const day = m[1] ? Number(m[1]) : null;
    if (day !== null && (day < 1 || day > 31)) return null;
    return { unit: "month", interval: 1, weekday: null, monthDay: day };
  }
  m = s.match(/^every (\w+) months?(?: on the (\d{1,2})(?:st|nd|rd|th)?)?$/);
  if (m) {
    const interval = count(m[1]!);
    if (!interval || interval > 12) return null;
    return { unit: "month", interval, weekday: null, monthDay: m[2] ? Number(m[2]) : null };
  }
  return null;
}
