import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCallRecords = vi.hoisted(() => vi.fn());
vi.mock("@/lib/village/records-client", () => ({ callRecords: mockCallRecords }));

import { getCustomerTotals } from "@/lib/village/customer-totals-client";

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures/records/customers.totals.200.json"), "utf8"),
) as Record<string, unknown>;

beforeEach(() => mockCallRecords.mockReset());

describe("getCustomerTotals", () => {
  it("reads village's recorded reply", async () => {
    mockCallRecords.mockResolvedValueOnce({ ok: true, status: 200, replayed: false, body: fixture });
    const totals = await getCustomerTotals("tenant-A", "crm 1");
    expect(mockCallRecords).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      method: "GET",
      path: "/customers/totals?id=crm%201",
    });
    expect(totals).toMatchObject({
      jobsCount: 19,
      doneJobsCount: 17,
      upcomingJobsCount: 2,
      lifetimeCents: 214000,
      owedCents: 24000,
    });
  });

  it("is null when village cannot answer", async () => {
    mockCallRecords.mockResolvedValueOnce({ ok: false, status: 404, code: "not_found" });
    expect(await getCustomerTotals("tenant-A", "x")).toBeNull();
  });
});
