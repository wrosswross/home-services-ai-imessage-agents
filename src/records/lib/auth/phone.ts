export function toE164(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  // Explicit international entry (leading +); honor the country code as typed.
  if (trimmed.startsWith("+")) return `+${digits}`;
  // Bare input: default to US national format (legacy behavior).
  return digits.startsWith("1") ? `+${digits}` : `+1${digits}`;
}

// ─── Strict E.164 normalization (comms-parity) ─────────────────────────────
//
// `toE164` above is intentionally lenient; it's used on the auth OTP path
// (login/signup/bind-phone), where Twilio Verify (not comms) owns delivery,
// and where "don't double up an already-present country code" is the more
// forgiving, user-friendly behavior.
//
// The functions below are ported from the messaging side's identity normalizer
// (`src/lib/identity/normalize.ts`: `normalizePhone` / `tryNormalizePhone`)
// and must behave identically to that file. Use these, not `toE164`, at any boundary where a phone
// number is persisted somewhere comms will later look it up (public.users,
// CrewMember.phone, ParentInvitation.parentPhone) or is sent directly to
// comms (Inngest events, the inbox thread-resolve batch call). Comms keys
// identity off the exact normalized string, so village must produce the
// same string comms would for the same raw input.
//
// Both sides previously prepended "+1" to a bare 11-digit number that already
// started with "1", producing "+114045550101". That unroutable value put
// providers into Blooio group chats under a number that could not receive
// anything, so documents were delivered to threads the provider was not
// really in, and it broke customer matching badly enough to need the
// last-10-digit workaround in `phoneDigitsKey`. Comms was fixed; this is the
// matching change. Do not "restore" the old behavior for parity.
export class InvalidPhoneError extends Error {
  constructor(input: string, reason: string) {
    super(`Invalid phone "${input}": ${reason}`);
    this.name = "InvalidPhoneError";
  }
}

// E.164: + followed by 7–15 digits total, first digit 1-9 (mirrors comms'
// E164_PATTERN exactly).
const STRICT_E164_PATTERN = /^\+[1-9]\d{6,14}$/;

/**
 * Strictly normalize an arbitrary phone string to E.164, mirroring
 * the messaging side's `normalizePhone`. Throws `InvalidPhoneError` on failure.
 */
export function normalizePhoneStrict(input: string): string {
  if (!input || typeof input !== "string") {
    throw new InvalidPhoneError(input, "empty input");
  }

  const trimmed = input.trim();
  const hasPlus = trimmed.startsWith("+");
  const digitsOnly = trimmed.replace(/\D/g, "");

  if (digitsOnly.length === 0) {
    throw new InvalidPhoneError(input, "no digits found");
  }

  // No "+" prefix → assume NANP, but a bare 11-digit string starting with "1"
  // already carries its country code (this is how Supabase auth and
  // public.users store numbers), so only prepend +1 when it is actually
  // missing. Mirrors comms' normalizePhone exactly.
  const alreadyHasCountryCode = digitsOnly.length === 11 && digitsOnly.startsWith("1");
  const normalized =
    hasPlus || alreadyHasCountryCode ? `+${digitsOnly}` : `+1${digitsOnly}`;

  if (!STRICT_E164_PATTERN.test(normalized)) {
    throw new InvalidPhoneError(
      input,
      `result "${normalized}" does not match E.164 (must be +[1-9]\\d{6,14})`,
    );
  }

  return normalized;
}

/**
 * True for NANP numbers that must never be texted: area code 555, or
 * exchange 555 (including reserved 555-01xx fiction numbers). Keep in sync
 * with the messaging side `isNonRoutableNanpPhone` in `src/lib/identity/normalize.ts`.
 */
export function isNonRoutableNanpPhone(phoneE164: string): boolean {
  const digits = phoneE164.replace(/\D/g, "");
  if (digits.length !== 11 || !digits.startsWith("1")) return false;
  const npa = digits.slice(1, 4);
  const nxx = digits.slice(4, 7);
  return npa === "555" || nxx === "555";
}

/** Same as `normalizePhoneStrict` but returns `null` instead of throwing. */
export function tryNormalizePhoneStrict(input: string): string | null {
  try {
    return normalizePhoneStrict(input);
  } catch {
    return null;
  }
}

/**
 * Convert a Supabase `auth.users.phone` value to E.164.
 *
 * Supabase stores the OTP-verified number as E.164 with the "+" stripped
 * ("14045550101", "380680732202"), so the country code is always already
 * present. Do NOT put these through `normalizePhoneStrict`: its NANP default
 * would turn a Ukrainian "380680732202" into "+1380680732202". Restoring the
 * "+" is the whole job. Falls back to the strict normalizer only if the
 * result is not valid E.164, and returns null if that fails too.
 */
export function authPhoneToE164(authPhone: string | null | undefined): string | null {
  if (!authPhone) return null;
  const digits = authPhone.replace(/\D/g, "");
  if (!digits) return null;

  // A 10-digit value has no country code, so it is not the documented auth
  // shape. "+4045550101" would still satisfy the E.164 pattern (as Romania),
  // so this case has to be caught before the plus is prepended.
  if (digits.length === 10) return tryNormalizePhoneStrict(digits);

  const candidate = `+${digits}`;
  return STRICT_E164_PATTERN.test(candidate) ? candidate : tryNormalizePhoneStrict(authPhone);
}
