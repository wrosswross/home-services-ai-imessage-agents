import { describe, expect, it } from "vitest";

import { buildChartWindow, inclusiveDateBounds } from "@/lib/provider/chart-windows";

describe("inclusiveDateBounds", () => {
  it("includes today when the window ends mid-day (through now)", () => {
    const bounds = inclusiveDateBounds(
      new Date("2026-07-10T12:00:00.000Z"),
      new Date("2026-08-08T16:20:00.000Z"),
    );
    expect(bounds.startStr).toBe("2026-07-10");
    expect(bounds.endStr).toBe("2026-08-08");
  });

  it("excludes an exclusive midnight end bound", () => {
    const bounds = inclusiveDateBounds(
      new Date("2026-08-01T00:00:00.000Z"),
      new Date("2026-09-01T00:00:00.000Z"),
    );
    expect(bounds.startStr).toBe("2026-08-01");
    expect(bounds.endStr).toBe("2026-08-31");
  });
});

describe("buildChartWindow", () => {
  it("ends last_30_days at now (not midnight)", () => {
    const now = new Date("2026-08-08T16:20:00.000Z");
    const w = buildChartWindow("last_30_days", now);
    expect(w.end.toISOString()).toBe(now.toISOString());
    expect(w.label).toBe("last 30 days");
  });
});
