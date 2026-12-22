import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";

// Customer.phone is VarChar(20) and Customer.zip VarChar(10). Postgres rejects
// the whole insert when one value is too long, so anything a stranger typed (a
// lead ad, a public form, an import) goes through these before a write.
const PHONE_MAX = 20;
const ZIP_MAX = 10;
const MIN_PHONE_DIGITS = 10;

/**
 * A phone a customer row can keep: E.164 from the same normalizer comms uses,
 * with at least 10 digits and at most the column's 20 characters. Anything
 * else (Meta's "<test lead: dummy data for phone_number>", a 7-digit local
 * number, a sentence) is dropped rather than stored as typed.
 */
export function customerPhone(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const normalized = tryNormalizePhoneStrict(raw);
  if (!normalized) return null;
  if (normalized.replace(/\D/g, "").length < MIN_PHONE_DIGITS) return null;
  return normalized.length <= PHONE_MAX ? normalized : null;
}

/**
 * The phone resolveOrCreateCustomer stores. Owners type customers in by hand
 * (quotes, invoices, imports), sometimes as a 7-digit local number, and those
 * have always been saved: E.164 when it normalizes, else as typed when it fits
 * the column. Only a value too long for the column is dropped. External
 * sources (Meta) pass through the stricter customerPhone first.
 */
export function phoneForColumn(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const normalized = tryNormalizePhoneStrict(trimmed);
  if (normalized && normalized.length <= PHONE_MAX) return normalized;
  return trimmed.length <= PHONE_MAX ? trimmed : null;
}

// Not part of a longer digit run, so "123456" and phone numbers never match.
// The ZIP+4 dash is optional: "303191234" is a ZIP+4 typed without it.
const US_ZIP = /(?<!\d)(\d{5})(?:-?(\d{4}))?(?!\d)/g;

/**
 * A US ZIP ("30319" or "30319-1234") read out of whatever was typed in a ZIP
 * field: "30319, Atlanta GA" gives "30319". When the text holds several (a
 * full address with a five-digit street number), the last one wins, since the
 * ZIP ends a US address. Null when there is none.
 */
export function extractUsZip(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const matches = [...raw.matchAll(US_ZIP)];
  const last = matches[matches.length - 1];
  if (!last) return null;
  return last[2] ? `${last[1]}-${last[2]}` : last[1]!;
}

// A non-US postal code as typed ("M5V 3L9"): letters, digits, spaces, dashes.
const POSTAL_SHAPE = /^[A-Za-z0-9](?:[A-Za-z0-9 -]*[A-Za-z0-9])?$/;

/**
 * A ZIP field from an external form (Meta): the US ZIP read out of it, else a
 * postal code kept as typed when it fits the column ("M5V 3L9"), else null.
 */
export function postalCode(raw: string | null | undefined): string | null {
  const us = extractUsZip(raw);
  if (us) return us;
  const trimmed = raw?.trim();
  return trimmed && trimmed.length <= ZIP_MAX && POSTAL_SHAPE.test(trimmed) ? trimmed : null;
}

/**
 * The ZIP resolveOrCreateCustomer stores: as typed when it fits the column
 * (what owners entered has always been kept), else the US ZIP read out of it.
 */
export function zipForColumn(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.length <= ZIP_MAX ? trimmed : extractUsZip(trimmed);
}
