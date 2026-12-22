// Classify one cell for header scoring and column shapes. Uses the same
// parsers the import writes with, so a "phone-like" cell here is one the
// phone transform would accept.

import { parseBool, parseDate, parseEmails, parseMoney, parsePhones } from "@/lib/import/parse-values";

export type ValueKind = "empty" | "email" | "phone" | "date" | "number" | "money" | "bool" | "text";

const NUMBER = /^-?\d+(?:\.\d+)?$/;

/** The most specific kind a single cell fits. */
export function valueKind(raw: string): ValueKind {
  const s = raw.trim();
  if (!s) return "empty";
  if (parseEmails(s).length > 0 && !/\s/.test(s.replace(/,\s*/g, ","))) return "email";
  if (parsePhones(s).length > 0) return "phone";
  if (parseDate(s, "mdy") || parseDate(s, "dmy")) return "date";
  if (NUMBER.test(s)) return "number";
  if (parseMoney(s)) return "money";
  if (parseBool(s) !== null && s.length <= 3) return "bool";
  return "text";
}

/** True when a cell reads as a label rather than a value. */
export function isTexty(raw: string): boolean {
  return valueKind(raw) === "text";
}

const MAX_SHAPE_LENGTH = 24;

/**
 * Character shape of a value: digits become d, letter runs become a,
 * punctuation stays. "(404) 555-1234" is "(ddd) ddd-dddd", "$1,234.50" is
 * "$d,ddd.dd". Long free text collapses to "text".
 */
export function valueShape(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  // Letters first, so the "d" placeholders are not swallowed as a letter run.
  const shape = s.replace(/[A-Za-z]+/g, "a").replace(/[0-9]/g, "d").replace(/\s+/g, " ");
  return shape.length > MAX_SHAPE_LENGTH ? "text" : shape;
}
