import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: m.queryRaw } }));

import { getDailyInvoiceRevenue, getRevenueByCustomer } from "@/lib/provider/analytics-chart-data";

const TENANT = "22222222-2222-4222-8222-222222222222";
const window = {
  start: new Date("2026-11-01T00:00:00.000Z"),
  end: new Date("2026-11-28T00:00:00.000Z"),
  label: "this month",
};

const sqlText = () => (m.queryRaw.mock.calls[0]![0] as Prisma.Sql).strings.join("?");

// Refunds reduce Collected everywhere: a refunded
// invoice stays "paid", so every paid sum subtracts refunded_cents.
describe("chart Collected sums net refunds", () => {
  beforeEach(() => m.queryRaw.mockReset().mockResolvedValue([]));

  it("daily revenue subtracts refunded_cents", async () => {
    await getDailyInvoiceRevenue(TENANT, window);
    expect(sqlText()).toContain("SUM(total_cents - refunded_cents)");
  });

  it("revenue by customer subtracts refunded_cents after tips", async () => {
    await getRevenueByCustomer(TENANT, window);
    expect(sqlText()).toContain("COALESCE(i.tip_cents, 0) - i.refunded_cents");
  });
});
