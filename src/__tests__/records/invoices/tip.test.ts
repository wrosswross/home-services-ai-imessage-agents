import { describe, expect, it } from "vitest";
import {
  MAX_TIP_MULTIPLIER,
  invoiceCollectedCents,
  parseProviderTipCents,
  parseTipCents,
} from "@/records/lib/invoices/tip";

describe("invoiceCollectedCents", () => {
  it("adds tip to invoice total", () => {
    expect(invoiceCollectedCents({ totalCents: 10000, tipCents: 2000 })).toBe(12000);
  });

  it("nets a refund: $1 paid then $1 refunded is $0 collected", () => {
    expect(invoiceCollectedCents({ totalCents: 100, tipCents: 0, refundedCents: 100 })).toBe(0);
    expect(invoiceCollectedCents({ totalCents: 100, tipCents: 0, refundedCents: 0 })).toBe(100);
  });

  it("treats missing tip as 0", () => {
    expect(invoiceCollectedCents({ totalCents: 10000 })).toBe(10000);
    expect(invoiceCollectedCents({ totalCents: 10000, tipCents: null })).toBe(10000);
  });
});

describe("parseTipCents (lenient / Stripe)", () => {
  it("returns 0 for missing or invalid values", () => {
    expect(parseTipCents(undefined, 10000)).toBe(0);
    expect(parseTipCents(null, 10000)).toBe(0);
    expect(parseTipCents("100", 10000)).toBe(0);
    expect(parseTipCents(10.5, 10000)).toBe(0);
    expect(parseTipCents(-100, 10000)).toBe(0);
    expect(parseTipCents(0, 10000)).toBe(0);
  });

  it("accepts a positive integer tip", () => {
    expect(parseTipCents(2000, 10000)).toBe(2000);
  });

  it("clamps to 5× invoice total", () => {
    expect(parseTipCents(100_000, 10_000)).toBe(10_000 * MAX_TIP_MULTIPLIER);
  });

  it("allows any non-negative tip when invoice total is 0 (cap is 0)", () => {
    expect(parseTipCents(500, 0)).toBe(0);
  });
});

describe("parseProviderTipCents (strict)", () => {
  it("treats missing tip as 0", () => {
    expect(parseProviderTipCents(undefined, 10000)).toEqual({
      ok: true,
      tipCents: 0,
    });
    expect(parseProviderTipCents(null, 10000)).toEqual({
      ok: true,
      tipCents: 0,
    });
  });

  it("accepts 0 and positive integers", () => {
    expect(parseProviderTipCents(0, 10000)).toEqual({ ok: true, tipCents: 0 });
    expect(parseProviderTipCents(1500, 10000)).toEqual({
      ok: true,
      tipCents: 1500,
    });
  });

  it("rejects non-integers and negatives", () => {
    expect(parseProviderTipCents(1.5, 10000).ok).toBe(false);
    expect(parseProviderTipCents(-1, 10000).ok).toBe(false);
    expect(parseProviderTipCents("20", 10000).ok).toBe(false);
  });

  it("rejects tips over 5× invoice total", () => {
    const result = parseProviderTipCents(50_001, 10_000);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/5×/);
    }
  });
});
