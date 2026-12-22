// Comms re-validates the optional booking.created field before any send.

export const BOOKING_SMS_OVERRIDE_MAX = 1600;

const PLACEHOLDER_TOKEN = /\[[A-Za-z]+\]/;

export type BookingSmsOverrideParse =
  | { ok: true; value: undefined }
  | { ok: true; value: string }
  | { ok: false; error: string };

export function parseBookingSmsBodyOverride(raw: unknown): BookingSmsOverrideParse {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== "string") {
    return { ok: false, error: "invalid" };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "empty" };
  if (trimmed.length > BOOKING_SMS_OVERRIDE_MAX) return { ok: false, error: "oversize" };
  if (PLACEHOLDER_TOKEN.test(trimmed)) return { ok: false, error: "placeholder" };
  return { ok: true, value: trimmed };
}
