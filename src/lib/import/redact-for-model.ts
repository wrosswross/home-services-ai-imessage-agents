// Strip contact details out of free text before Haiku reads it. Extraction
// only needs to know what work was done and what was paid; it never sees a
// phone number, an email or an address.

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?:\s*(?:x|ext\.?)\s*\d{1,6})?/gi;
const STREET_SUFFIX =
  "st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|blvd|boulevard|way|pl|place|cir|circle|pkwy|parkway|hwy|highway|ter|terrace|trl|trail|loop|run|pass|sq|square|xing|crossing|pt|point|cv|cove|row|walk|path|pike|bend|ridge|trce|trace";
// A street address, with an optional ", City, ST 12345" tail.
const ADDRESS = new RegExp(
  `\\b\\d{1,6}[A-Za-z]?\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Za-z0-9'.-]+\\s+){0,4}(?:${STREET_SUFFIX})\\b\\.?(?:,?\\s*[A-Za-z .]+,?\\s+[A-Za-z]{2}\\b\\.?)?(?:\\s+\\d{5}(?:-\\d{4})?)?`,
  "gi",
);
const PO_BOX = /\bp\.?\s*o\.?\s*box\s*\d+/gi;
const ZIP_ALONE = /\b\d{5}(?:-\d{4})\b/g;

/**
 * Replace emails, phones and addresses with placeholders. `known` lists the
 * run's own address strings so an address with no street suffix is caught too.
 */
export function redactForModel(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const k of known) {
    if (k.length >= 6 && out.toLowerCase().includes(k.toLowerCase())) {
      out = out.replace(new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[address]");
    }
  }
  return out
    .replace(EMAIL, "[email]")
    .replace(PHONE, "[phone]")
    .replace(PO_BOX, "[address]")
    .replace(ADDRESS, "[address]")
    .replace(ZIP_ALONE, "[address]");
}
