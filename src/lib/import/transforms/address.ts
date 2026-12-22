// Address transforms. One address per customer in v1; extra properties stay on
// their bookings and in the note, so these only need to read, not geocode.

export type AddressParts = {
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

const STATE = "[A-Za-z]{2}";
const ZIP = "\\d{5}(?:-\\d{4})?";
const FULL = new RegExp(`^(.+?),\\s*([^,]+?),?\\s+(${STATE})\\.?,?\\s+(${ZIP})$`);
const NO_ZIP = new RegExp(`^(.+?),\\s*([^,]+?),?\\s+(${STATE})$`);
const STREET_ZIP = new RegExp(`^(.+?),?\\s+(${ZIP})$`);

const tidy = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Split "118 Peachtree Way, Brookhaven, GA 30319" into its parts. */
export function addressSingleCell(raw: string): AddressParts | null {
  const s = tidy(raw.replace(/\n/g, ", "));
  if (!s) return null;
  const full = s.match(FULL);
  if (full) return { street: tidy(full[1]!), city: tidy(full[2]!), state: full[3]!.toUpperCase(), zip: full[4]! };
  const noZip = s.match(NO_ZIP);
  if (noZip) return { street: tidy(noZip[1]!), city: tidy(noZip[2]!), state: noZip[3]!.toUpperCase(), zip: null };
  const streetZip = s.match(STREET_ZIP);
  if (streetZip && /^\d/.test(s)) return { street: tidy(streetZip[1]!.replace(/,$/, "")), city: null, state: null, zip: streetZip[2]! };
  // A bare street still places the customer; the rest stays empty.
  if (/^\d+\s+\S+/.test(s) && !s.includes(",")) return { street: s, city: null, state: null, zip: null };
  return null;
}

/** One part of a split address. ZIP and state cells must look like one. */
export function addressPart(raw: string, field: "street" | "city" | "state" | "zip"): string | null {
  const s = tidy(raw);
  if (!s) return null;
  if (field === "zip") {
    const digits = s.match(/^(\d{5})(?:-?\d{4})?$/);
    if (digits) return digits[1]!;
    // Spreadsheets drop the leading zero of New England ZIPs.
    return /^\d{4}$/.test(s) ? `0${s}` : null;
  }
  if (field === "state") return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : /^[A-Za-z .]{4,20}$/.test(s) ? s : null;
  return s;
}
