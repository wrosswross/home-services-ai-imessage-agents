// One customer hears about one moment once. The key is tenant +
// recipient + kind + booking + slot; free text adds a hash of the body so two
// different replies are not mistaken for one.

import { createHash } from "node:crypto";

import { FREE_TEXT_KINDS, type GatewayKind } from "@/lib/gateway/kinds";

export const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Lowercased email, or the phone's last 10 digits, so formats don't split a key. */
export function normalizeRecipient(recipient: string): string {
  const value = recipient.trim();
  if (value.includes("@")) return value.toLowerCase();
  const digits = value.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : value;
}

export function bodyHash(body: string): string {
  const normalized = body.trim().replace(/\s+/g, " ").toLowerCase();
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function buildDedupeKey(input: {
  tenantId: string;
  recipient: string;
  kind: GatewayKind;
  bookingId?: string | null;
  slot?: string | null;
  body: string;
  /** The setting behind the message, when one kind covers several moments. */
  variant?: string | null;
}): string {
  const parts = [
    input.tenantId,
    normalizeRecipient(input.recipient),
    input.kind,
    input.variant ?? "-",
    input.bookingId ?? "-",
    input.slot ?? "-",
  ];
  // Without a slot the text is what tells two moments apart (a reminder for
  // the new time after a same-day move, a deposit receipt and a final one).
  if (FREE_TEXT_KINDS.has(input.kind) || !input.slot) {
    parts.push(bodyHash(input.body));
  }
  return parts.join("|");
}
