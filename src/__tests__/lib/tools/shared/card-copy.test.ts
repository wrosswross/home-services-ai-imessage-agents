import { describe, expect, it } from "vitest";

import { DONE_BOOKING_STATUSES, OPEN_BOOKING_STATUSES } from "@/lib/provider/booking-status";
import { cardText } from "@/lib/tools/shared/card-copy";
import { cardClock, cardDay, cardMonth } from "@/lib/tools/shared/card-format";

describe("card copy", () => {
  it("fills values per language", () => {
    const vars = { amount: "$10", done: 4, upcoming: 2 };
    expect(cardText("en", "lifetimeDoneUpcoming", vars)).toBe("$10, 4 done, 2 upcoming");
    expect(cardText("es", "lifetimeDoneUpcoming", vars)).toBe("$10, 4 hechos, 2 próximos");
    expect(cardText("uk", "lifetimeDone", vars)).toBe("$10, виконано 4");
  });

  it("formats days, times and months in the owner's locale", () => {
    const wallNow = new Date("2026-11-26T10:00:00Z");
    expect(cardDay(new Date("2026-11-27T08:00:00Z"), wallNow, "es")).toBe("Mañana");
    expect(cardClock(new Date("2026-11-26T13:00:00Z"), "en")).toBe("1:00 PM");
    expect(cardMonth(new Date("2025-06-01T12:00:00Z"), wallNow, "es")).toBe("junio 2025");
  });

  it("has no em dashes in any language", () => {
    for (const lang of ["en", "es", "uk"] as const) {
      expect(cardText(lang, "remindPrompt", { name: "A", amount: "$1" })).not.toContain("—");
    }
  });
});

describe("one reading of booking statuses", () => {
  it("counts confirmed as done, never as upcoming", () => {
    expect(DONE_BOOKING_STATUSES.has("confirmed")).toBe(true);
    expect(OPEN_BOOKING_STATUSES.has("confirmed")).toBe(false);
    for (const s of DONE_BOOKING_STATUSES) expect(OPEN_BOOKING_STATUSES.has(s)).toBe(false);
  });
});
