import { describe, expect, it } from "vitest";

import {
  DEFAULT_TAPBACK_WINDOW,
  EXCLUDE_TAPBACK_ROWS,
  evaluateTapbackPolicy,
  isTapbackMarkerRow,
  tapbackMarkerSid,
  type VillageOutboundRow,
} from "@/lib/presence/reaction-policy";

const text = (body = "Booked for Thursday."): VillageOutboundRow => ({
  body,
  blooioMessageSid: `msg-${Math.random().toString(36).slice(2)}`,
});
const tapback = (inbound = "in-1"): VillageOutboundRow => ({
  body: "TAPBACK: love",
  blooioMessageSid: tapbackMarkerSid(inbound),
});

describe("EXCLUDE_TAPBACK_ROWS", () => {
  it("keeps rows with no Blooio sid (email, failed sends) in thread views", () => {
    expect(EXCLUDE_TAPBACK_ROWS.OR).toContainEqual({ blooioMessageSid: null });
  });

  it("drops rows whose sid carries the tapback prefix", () => {
    expect(EXCLUDE_TAPBACK_ROWS.OR).toContainEqual({
      NOT: { blooioMessageSid: { startsWith: "tapback:" } },
    });
  });
});

describe("isTapbackMarkerRow", () => {
  it("recognizes the tapback sid prefix", () => {
    expect(isTapbackMarkerRow(tapback())).toBe(true);
    expect(isTapbackMarkerRow(text())).toBe(false);
    expect(isTapbackMarkerRow({ body: "TAPBACK: love", blooioMessageSid: null })).toBe(false);
  });
});

describe("evaluateTapbackPolicy", () => {
  it("allows the first tapback in a new thread", () => {
    expect(evaluateTapbackPolicy([])).toEqual({ allowed: true });
  });

  it("never allows two tapbacks in a row", () => {
    expect(evaluateTapbackPolicy([tapback(), text(), text(), text(), text(), text()])).toEqual({
      allowed: false,
      reason: "consecutive",
    });
  });

  it("caps tapbacks at one per three Village outbounds", () => {
    // Newest first: a tapback that rode with the last reply (2 rows back).
    expect(evaluateTapbackPolicy([text(), tapback(), text()])).toEqual({
      allowed: false,
      reason: "window_cap",
    });
    // Two text rows since the last tapback: the new one is the third row.
    expect(evaluateTapbackPolicy([text(), text(), tapback()])).toEqual({ allowed: true });
    expect(DEFAULT_TAPBACK_WINDOW).toBe(3);
  });

  it("allows again once two text replies have gone out", () => {
    const rows = [text(), text(), tapback(), text()];
    expect(evaluateTapbackPolicy(rows).allowed).toBe(true);
  });

  it("honors custom window settings", () => {
    expect(evaluateTapbackPolicy([text(), tapback()], { window: 3 }).allowed).toBe(false);
    expect(evaluateTapbackPolicy([text(), tapback()], { window: 2 }).allowed).toBe(true);
    expect(evaluateTapbackPolicy([], { maxPerWindow: 0 })).toEqual({
      allowed: false,
      reason: "window_cap",
    });
  });
});
