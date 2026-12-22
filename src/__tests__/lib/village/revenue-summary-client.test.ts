import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCallRecords = vi.hoisted(() => vi.fn());
vi.mock("@/lib/village/records-client", () => ({ callRecords: mockCallRecords }));

import { getRevenueSummary } from "@/lib/village/revenue-summary-client";

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures/records/revenue-summary.json"), "utf8"),
) as Record<string, unknown>;

beforeEach(() => mockCallRecords.mockReset());

describe("getRevenueSummary", () => {
  it("reads village's recorded reply", async () => {
    mockCallRecords.mockResolvedValueOnce({ ok: true, status: 200, replayed: false, body: fixture });
    const summary = await getRevenueSummary("tenant-A");
    expect(mockCallRecords).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      method: "GET",
      path: "/revenue-summary",
    });
    expect(summary?.weekly).toHaveLength(8);
    expect(summary?.monthToDate.start).toBe("2026-11-01");
  });

  it("is null when village is unreachable or off contract", async () => {
    mockCallRecords.mockResolvedValueOnce({ ok: false, status: 502, code: "unreachable" });
    expect(await getRevenueSummary("tenant-A")).toBeNull();
    mockCallRecords.mockResolvedValueOnce({ ok: true, status: 200, replayed: false, body: { contractVersion: 1 } });
    expect(await getRevenueSummary("tenant-A")).toBeNull();
  });
});
