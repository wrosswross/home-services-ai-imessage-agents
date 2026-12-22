// Shared confirmation classifier for pending relay and document-send fast paths.
// Bare "yes" / "send it" may fire. Anything about another customer, or a longer
// instruction, must not auto-send.

export const DEFAULT_PENDING_CONFIRM_TTL_MS = 30 * 60 * 1000;

const ALLOWLIST = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "ok",
  "okay",
  "please",
  "pls",
  "send",
  "it",
  "go",
  "ahead",
  "do",
  "approved",
  "approve",
  "confirm",
  "confirmed",
  "looks",
  "good",
  "sounds",
  "that",
  "works",
  "yea",
  "ya",
  "y",
  "👍",
  "✅",
  "lgtm",
  "ship",
  "to",
]);

const SEND_PHRASES = new Set([
  "send it",
  "please send",
  "go ahead",
  "good to go",
  "looks good",
  "lgtm",
  "ship it",
  "do it",
  "yes send it",
  "yeah send it",
  "please do",
  "yes please",
]);

const THUMBS_ONLY_RE = /^(👍|✅|👍🏻|👍🏼|👍🏽|👍🏾|👍🏿)$/u;

export type ConfirmationDecision =
  | { fire: true }
  | {
      fire: false;
      reason: "not_bare_affirmation" | "names_other_customer" | "expired" | "no_match";
    };

export type ClassifyConfirmationOpts = {
  pendingCustomerFirstName: string | null;
  otherCustomerFirstNames: string[];
  pendingCreatedAt: string | Date | null;
  now?: Date;
  ttlMs?: number;
};

export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0]?.trim() ?? "";
  return first || null;
}

/** Case-insensitive whole-word match for a person name. */
export function mentionsName(body: string, name: string | null | undefined): boolean {
  const needle = name?.trim();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(body);
}

export function otherCustomerFirstNames(
  pendingFirstName: string | null,
  inFlightFirstName: string | null,
): string[] {
  const other = inFlightFirstName?.trim() || null;
  if (!other) return [];
  if (
    pendingFirstName &&
    other.toLowerCase() === pendingFirstName.trim().toLowerCase()
  ) {
    return [];
  }
  return [other];
}

function tokenize(body: string): string[] {
  return body
    .replace(/[^\p{L}\p{N}\s👍✅]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function isBareAffirmation(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) return false;
  if (THUMBS_ONLY_RE.test(trimmed)) return true;
  const words = tokenize(trimmed);
  if (words.length === 0 || words.length > 4) return false;
  const phrase = words.join(" ");
  if (SEND_PHRASES.has(phrase)) return true;
  return words.every((word) => ALLOWLIST.has(word));
}

export function classifyConfirmation(
  body: string,
  opts: ClassifyConfirmationOpts,
): ConfirmationDecision {
  const trimmed = body.trim();
  if (!trimmed) return { fire: false, reason: "no_match" };

  const ttlMs = opts.ttlMs ?? DEFAULT_PENDING_CONFIRM_TTL_MS;
  const now = opts.now ?? new Date();
  if (opts.pendingCreatedAt) {
    const created =
      typeof opts.pendingCreatedAt === "string"
        ? new Date(opts.pendingCreatedAt)
        : opts.pendingCreatedAt;
    if (!Number.isNaN(created.getTime()) && now.getTime() - created.getTime() > ttlMs) {
      return { fire: false, reason: "expired" };
    }
  }

  const namesOther = opts.otherCustomerFirstNames.some(
    (name) =>
      mentionsName(trimmed, name) &&
      !mentionsName(trimmed, opts.pendingCustomerFirstName),
  );
  if (namesOther) {
    return { fire: false, reason: "names_other_customer" };
  }

  if (isBareAffirmation(trimmed)) return { fire: true };
  return { fire: false, reason: "not_bare_affirmation" };
}
