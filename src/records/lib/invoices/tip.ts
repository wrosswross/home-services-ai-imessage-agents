/**
 * Shared tip validation for invoice Stripe checkout and provider mark-paid /
 * edit-tip flows. Money stays integer cents.
 */

/**
 * Tip presets on the public invoice, as a share of the subtotal (the
 * conventional base for tips). The payouts pitch shows the same buttons.
 */
export const TIP_PRESETS = [0.15, 0.18, 0.2] as const;

/** Tips cannot exceed 5× the invoice total; guards against fat-finger / abuse. */
export const MAX_TIP_MULTIPLIER = 5;

/**
 * Gross collected on a paid invoice: job total + tip.
 * Use for analytics / KPIs / "money in". Do not use for amount-due.
 */
export function invoiceCollectedCents(inv: {
  totalCents: number;
  tipCents?: number | null;
  /** Refunded so far: collected money nets it out. */
  refundedCents?: number | null;
}): number {
  return inv.totalCents + (inv.tipCents ?? 0) - (inv.refundedCents ?? 0);
}

/**
 * Lenient parse for customer-supplied tips (public Stripe checkout).
 * Returns 0 when missing/invalid; clamps to the 5× ceiling.
 */
export function parseTipCents(raw: unknown, invoiceTotalCents: number): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    return 0;
  }
  const cap = Math.max(invoiceTotalCents * MAX_TIP_MULTIPLIER, 0);
  return Math.min(raw, cap);
}

export type ProviderTipResult = { ok: true; tipCents: number } | { ok: false; error: string };

/**
 * Strict parse for provider-entered tips (mark-paid / edit tip).
 * Missing/null → 0. Invalid shapes or over-cap → error (HTTP 400).
 */
export function parseProviderTipCents(raw: unknown, invoiceTotalCents: number): ProviderTipResult {
  if (raw === undefined || raw === null) {
    return { ok: true, tipCents: 0 };
  }
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    return { ok: false, error: "tipCents must be a non-negative integer" };
  }
  const cap = Math.max(invoiceTotalCents * MAX_TIP_MULTIPLIER, 0);
  if (raw > cap) {
    return {
      ok: false,
      error: `Tip cannot exceed ${MAX_TIP_MULTIPLIER}× the invoice total`,
    };
  }
  return { ok: true, tipCents: raw };
}
