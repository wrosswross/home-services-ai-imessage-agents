// Strip Unicode dashes that models often emit as "em dashes" in user-facing copy.
// Policy: agents must never send em dashes (U+2014) or en dashes (U+2013) to
// customers or providers over SMS/email. Prefer commas, periods, or "and".

const EM_OR_EN_DASH = /[\u2014\u2013]/g;

/**
 * Replace em dashes (U+2014) and en dashes (U+2013) with ASCII alternatives.
 * Spaced dash between words becomes ", "; lone dashes become commas.
 */
export function stripEmDashes(text: string): string {
  if (!text) return text;
  // Prefer ", " when the dash sits between words with surrounding spaces.
  let out = text.replace(/\s*[\u2014\u2013]\s*/g, ", ");
  // Any remaining unspaced dashes (rare) become a comma.
  out = out.replace(EM_OR_EN_DASH, ",");
  // Collapse accidental double spaces / ", ," artifacts.
  out = out.replace(/,\s*,+/g, ",").replace(/[ \t]{2,}/g, " ");
  return out;
}
