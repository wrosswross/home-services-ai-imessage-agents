import { describe, it, expect } from "vitest";

import {
  resolveRelativeDate,
  resolveWeekDays,
  validateStartIso,
} from "@/lib/scheduling/resolve-relative-date";

const TZ = "America/New_York";
/** Sunday 2026-05-31 noon Eastern */
const ANCHOR = new Date("2026-05-31T16:00:00.000Z");

describe("resolveRelativeDate", () => {
  it("tomorrow from Sunday 2026-05-31 → 2026-06-01", () => {
    const result = resolveRelativeDate("tomorrow", ANCHOR, TZ);
    expect(result).toEqual({ ok: true, dateIso: "2026-06-01" });
  });

  it("this Thursday from Sunday 2026-05-31 → 2026-06-04", () => {
    const result = resolveRelativeDate("this Thursday", ANCHOR, TZ);
    expect(result).toEqual({ ok: true, dateIso: "2026-06-04" });
  });

  it("next Thursday from Sunday 2026-05-31 → 2026-06-11", () => {
    const result = resolveRelativeDate("next Thursday", ANCHOR, TZ);
    expect(result).toEqual({ ok: true, dateIso: "2026-06-11" });
  });

  it("today returns anchor date", () => {
    const result = resolveRelativeDate("today", ANCHOR, TZ);
    expect(result).toEqual({ ok: true, dateIso: "2026-05-31" });
  });

  it("bare Thursday returns upcoming Thursday in same week", () => {
    const result = resolveRelativeDate("Thursday", ANCHOR, TZ);
    expect(result).toEqual({ ok: true, dateIso: "2026-06-04" });
  });
});

describe("resolveWeekDays", () => {
  it("next week from Sunday 2026-05-31 → Sun 06-07 through Sat 06-13", () => {
    const result = resolveWeekDays("next week", ANCHOR, TZ);
    expect(result).toEqual({
      ok: true,
      days: [
        "2026-06-07",
        "2026-06-08",
        "2026-06-09",
        "2026-06-10",
        "2026-06-11",
        "2026-06-12",
        "2026-06-13",
      ],
    });
  });

  it("this week from Sunday 2026-05-31 keeps today and later only", () => {
    const result = resolveWeekDays("this week", ANCHOR, TZ);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.days[0]).toBe("2026-05-31");
      expect(result.days).toHaveLength(7);
    }
  });

  it("non-week phrases are not matched", () => {
    expect(resolveWeekDays("next saturday", ANCHOR, TZ)).toEqual({ ok: false });
    expect(resolveWeekDays("tomorrow", ANCHOR, TZ)).toEqual({ ok: false });
  });
});

describe("validateStartIso", () => {
  it("rejects dates more than a year in the past", () => {
    const result = validateStartIso("2024-01-01T12:00:00-05:00", ANCHOR, TZ);
    expect(result.ok).toBe(false);
  });

  it("flags wrong year with helpful message", () => {
    const result = validateStartIso("2025-06-04T14:00:00-04:00", ANCHOR, TZ);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("2025");
      expect(result.message).toContain("2026");
    }
  });

  it("accepts a valid near-future ISO datetime", () => {
    const result = validateStartIso("2026-06-04T14:00:00-04:00", ANCHOR, TZ);
    expect(result).toEqual({ ok: true });
  });
});
