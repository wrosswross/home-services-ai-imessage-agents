// Deterministic masker for sample cells shown to the plan model. The model
// needs the SHAPE of a value to pick a column and transform, never the value:
// phones keep their punctuation and last two digits, emails keep the first
// letter and domain, house numbers and access codes are dropped.

// 10 or 11 digit numbers with the usual separators, optional extension.
const PHONE_IN_TEXT = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?:\s*(?:x|ext\.?)\s*\d{1,6})?/gi;
const EMAIL_IN_TEXT = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const STREET_SUFFIX =
  "st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|blvd|boulevard|way|pl|place|cir|circle|pkwy|parkway|hwy|highway|ter|terrace|trl|trail|loop|run|pass|sq|square|xing|crossing|pt|point|cv|cove|row|walk|path|pike|bend|ridge|trce|trace";
// A house number before up to four street words and a suffix, with an
// optional direction: "123 N Main St", "4501 Old Mill Road".
const HOUSE_NUMBER = new RegExp(
  `\\b\\d{1,6}[A-Za-z]?(?:-\\d{1,4})?\\s+(?=(?:[NSEW]\\.?\\s+)?(?:[A-Za-z0-9'.-]+\\s+){0,4}(?:${STREET_SUFFIX})\\b\\.?)`,
  "gi",
);
const PO_BOX = /\b(p\.?\s*o\.?\s*box)\s*\d+/gi;
const ACCESS_CODE = /\b((?:gate|door|lock|alarm|garage|key|access|entry)?\s*(?:code|pin|combo)\s*(?:is|:|#|-)?\s*)\d+/gi;

const maskPhone = (match: string): string => {
  const digits = match.replace(/\D/g, "").length;
  let seen = 0;
  // Keep the last two digits of the main number (before any extension).
  const mainDigits = match.replace(/\s*(?:x|ext\.?)\s*\d+$/i, "").replace(/\D/g, "").length;
  return match.replace(/\d/g, (d) => {
    seen++;
    if (seen > mainDigits) return "#";
    return seen > mainDigits - 2 && seen <= digits ? d : "#";
  });
};

/** Mask one cell for a model prompt. Safe to run on any cell. */
export function maskCell(value: string): string {
  if (!value) return value;
  return value
    .replace(EMAIL_IN_TEXT, (_m, first: string, domain: string) => `${first.toLowerCase()}***@${domain.toLowerCase()}`)
    .replace(PHONE_IN_TEXT, maskPhone)
    .replace(PO_BOX, "$1 #")
    .replace(ACCESS_CODE, "$1#")
    .replace(HOUSE_NUMBER, "");
}

/** Mask every cell of the sample rows. */
export function maskSampleRows(rows: string[][]): string[][] {
  return rows.map((row) => row.map(maskCell));
}

/** Mask a column's distinct values (status lists, tags) for a prompt. */
export function maskValues(values: string[] | null): string[] | null {
  return values ? values.map(maskCell) : null;
}
