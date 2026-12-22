// Pure functions for normalizing and validating phone numbers and email
// addresses. No external deps: all regex-based so they stay synchronous and
// testable without any I/O.

export class InvalidPhoneError extends Error {
  constructor(input: string, reason: string) {
    super(`Invalid phone "${input}": ${reason}`);
    this.name = "InvalidPhoneError";
  }
}

export class InvalidEmailError extends Error {
  constructor(input: string, reason: string) {
    super(`Invalid email "${input}": ${reason}`);
    this.name = "InvalidEmailError";
  }
}

// E.164: + followed by 7–15 digits total (minimum 7 matches the shortest real
// country + subscriber combinations; ITU-T allows 2–15 but sub-7 numbers are
// not assigned in practice and should be rejected as likely input errors).
const E164_PATTERN = /^\+[1-9]\d{6,14}$/;

/**
 * Normalize an arbitrary phone string to E.164 format.
 *
 * Rules:
 * - Strip everything except digits and a leading `+`.
 * - If no `+` prefix exists, assume NANP: an 11-digit string starting with `1`
 *   already carries the country code, anything else gets `+1` prepended.
 * - Validate the result matches E.164: `+` followed by 2–15 digits, first
 *   non-plus digit non-zero.
 *
 * Throws `InvalidPhoneError` on failure.
 */
export function normalizePhone(input: string): string {
  if (!input || typeof input !== "string") {
    throw new InvalidPhoneError(input, "empty input");
  }

  const trimmed = input.trim();

  // Keep leading + if present, strip everything else except digits.
  const hasPlus = trimmed.startsWith("+");
  const digitsOnly = trimmed.replace(/\D/g, "");

  if (digitsOnly.length === 0) {
    throw new InvalidPhoneError(input, "no digits found");
  }

  // `public.users.phone` stores NANP numbers as "14045550100" (country code, no
  // plus). Blindly prepending +1 produced "+114045550100", which Blooio cannot
  // route, so provider numbers silently dropped out of customer group chats.
  const alreadyHasCountryCode = digitsOnly.length === 11 && digitsOnly.startsWith("1");
  const normalized =
    hasPlus || alreadyHasCountryCode ? `+${digitsOnly}` : `+1${digitsOnly}`;

  if (!E164_PATTERN.test(normalized)) {
    throw new InvalidPhoneError(
      input,
      `result "${normalized}" does not match E.164 (must be +[1-9]\\d{1,14})`,
    );
  }

  return normalized;
}

/**
 * Same as `normalizePhone` but returns `null` instead of throwing.
 */
export function tryNormalizePhone(input: string): string | null {
  try {
    return normalizePhone(input);
  } catch {
    return null;
  }
}

/**
 * True for NANP numbers that must never hit Blooio: area code 555, or
 * exchange 555 (including reserved 555-01xx fiction numbers). Keep in sync
 * with village `isNonRoutableNanpPhone` in `src/lib/auth/phone.ts`.
 *
 * Screenshot / demo seeds use these on purpose. Production crons must not
 * treat them as real customers.
 */
export function isNonRoutableNanpPhone(phoneE164: string): boolean {
  const digits = phoneE164.replace(/\D/g, "");
  if (digits.length !== 11 || !digits.startsWith("1")) return false;
  const npa = digits.slice(1, 4);
  const nxx = digits.slice(4, 7);
  return npa === "555" || nxx === "555";
}

/**
 * Normalize an email address: trim whitespace and lowercase.
 * Validates basic structure (one `@`, non-empty parts, `.` in domain).
 *
 * Throws `InvalidEmailError` on failure.
 */
export function normalizeEmail(input: string): string {
  if (!input || typeof input !== "string") {
    throw new InvalidEmailError(input, "empty input");
  }

  const trimmed = input.trim().toLowerCase();
  const atIndex = trimmed.indexOf("@");

  if (atIndex === -1) {
    throw new InvalidEmailError(input, "missing @");
  }

  if (trimmed.indexOf("@", atIndex + 1) !== -1) {
    throw new InvalidEmailError(input, "multiple @ signs");
  }

  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);

  if (local.length === 0) {
    throw new InvalidEmailError(input, "empty local part");
  }

  if (domain.length === 0) {
    throw new InvalidEmailError(input, "empty domain");
  }

  if (!domain.includes(".")) {
    throw new InvalidEmailError(input, "domain missing dot");
  }

  // Guard against domains that are just a dot or start/end with a dot.
  if (domain.startsWith(".") || domain.endsWith(".")) {
    throw new InvalidEmailError(input, "domain starts or ends with dot");
  }

  return trimmed;
}

/**
 * Parse an RFC 5322-style "From" or "To" header value into a display name
 * and an email address.
 *
 * Handles:
 *   - `"Jane Doe <jane@example.com>"` → `{ name: "Jane Doe", email: "jane@example.com" }`
 *   - `'"Jane Doe" <jane@example.com>'` → `{ name: "Jane Doe", email: "jane@example.com" }`
 *   - `"<jane@example.com>"` → `{ name: null, email: "jane@example.com" }`
 *   - `"jane@example.com"` → `{ name: null, email: "jane@example.com" }`
 *
 * Does NOT throw: returns the raw value as email if parsing fails.
 */
export function parseEmailDisplayName(header: string): {
  name: string | null;
  email: string;
} {
  const trimmed = header.trim();

  // Match "Name <email>" or "<email>" patterns.
  const angleMatch = trimmed.match(/^(.*?)<([^>]+)>\s*$/);
  if (angleMatch) {
    const rawName = angleMatch[1].trim().replace(/^"|"$/g, "").trim();
    const email = angleMatch[2].trim().toLowerCase();
    return { name: rawName.length > 0 ? rawName : null, email };
  }

  // Bare email address.
  return { name: null, email: trimmed.toLowerCase() };
}
