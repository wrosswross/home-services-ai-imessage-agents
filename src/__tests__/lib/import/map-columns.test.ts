import { describe, it, expect, vi } from "vitest";

// map-columns imports callClaude → env validation. Unit tests only cover
// resolveMapping, so stub the LLM client before the module loads.
vi.mock("@/lib/claude", () => ({
  callClaude: vi.fn(),
  CLAUDE_SONNET: "claude-sonnet-stub",
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { resolveMapping, type RawMapping } from "@/lib/import/map-columns";

describe("resolveMapping", () => {
  it("keeps confident mappings and drops low-confidence / out-of-range ones", () => {
    const raw: RawMapping = {
      name: { columnIndex: 0, confidence: 0.95 },
      phone: { columnIndex: 1, confidence: 0.9 },
      email: { columnIndex: 2, confidence: 0.3 }, // dropped: low confidence
      revenueTotal: { columnIndex: 9, confidence: 0.9 }, // dropped: out of range
      revenueByServiceLine: [
        { columnIndex: 3, serviceLineName: "Mowing", confidence: 0.8 },
        { columnIndex: 4, serviceLineName: "Weak", confidence: 0.2 }, // dropped
      ],
    };

    const mapping = resolveMapping(raw, 5);

    expect(mapping.name).toBe(0);
    expect(mapping.phone).toBe(1);
    expect(mapping.email).toBeNull();
    expect(mapping.revenueTotal).toBeNull();
    expect(mapping.revenueByServiceLine).toEqual([
      { columnIndex: 3, serviceLineName: "Mowing" },
    ]);
  });

  it("returns all-null when nothing was mapped", () => {
    const mapping = resolveMapping({}, 3);
    expect(mapping.name).toBeNull();
    expect(mapping.revenueByServiceLine).toEqual([]);
  });

  it("does not let an unmapped Customer ID column poison name/phone mapping", () => {
    // Leading ID columns are omitted from RawMappingSchema on purpose; the
    // LLM should simply leave them unmapped while still mapping identity fields.
    const raw: RawMapping = {
      name: { columnIndex: 1, confidence: 0.92 },
      phone: { columnIndex: 2, confidence: 0.88 },
    };
    const mapping = resolveMapping(raw, 4);
    expect(mapping.name).toBe(1);
    expect(mapping.phone).toBe(2);
    expect(mapping.email).toBeNull();
  });
});
