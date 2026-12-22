import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetEarningsSnapshot = vi.hoisted(() => vi.fn());
const mockGetDailyInvoiceRevenue = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getEarningsSnapshot: mockGetEarningsSnapshot,
}));
vi.mock("@/lib/provider/analytics-chart-data", async () => {
  const actual = await vi.importActual<typeof import("@/lib/provider/analytics-chart-data")>(
    "@/lib/provider/analytics-chart-data",
  );
  return {
    ...actual,
    getDailyInvoiceRevenue: mockGetDailyInvoiceRevenue,
  };
});
const mockGetRevenueSummary = vi.hoisted(() => vi.fn());
const mockLoadLanguage = vi.hoisted(() => vi.fn(async () => "en"));
vi.mock("@/lib/tools/shared/card-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tools/shared/card-copy")>()),
  loadCardLanguage: mockLoadLanguage,
}));
vi.mock("@/lib/village/revenue-summary-client", () => ({
  getRevenueSummary: mockGetRevenueSummary,
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "app",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

import { getBusinessSnapshot } from "@/lib/tools/provider/get-business-snapshot";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (
  getBusinessSnapshot as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockGetRevenueSummary.mockResolvedValue(null);
  mockGetEarningsSnapshot.mockResolvedValue({
    windowStart: new Date(),
    windowEnd: new Date(),
    bookingsCompleted: 2,
    grossCents: 40000,
    payoutCents: 36000,
    invoicesPaidCount: 2,
    invoicesPaidTotalCents: 30000,
  });
  mockGetDailyInvoiceRevenue.mockResolvedValue([
    { day: "2026-08-01", revenueCents: 10000, tipCents: 0 },
    { day: "2026-08-02", revenueCents: 20000, tipCents: 500 },
  ]);
});

describe("get_business_snapshot", () => {
  it("returns prose plus a chart ui payload", async () => {
    const result = await handler({ window: "last_30_days" }, null);
    const normalized = normalizeToolHandlerResult(result);

    expect(normalized.text).toContain("Jobs completed: 2");
    expect(normalized.text).toContain("Booking gross (completed jobs): $400.00");
    expect(normalized.text).toContain("Invoice collections (paid invoices): 2 - $300.00");
    expect(normalized.text).toContain("Days with activity (also shown in the chart):");
    expect(normalized.text).toContain("$205.00");
    expect(normalized.ui).toEqual(
      expect.objectContaining({
        kind: "chart",
        title: expect.stringContaining("Invoice collections"),
      }),
    );
  });
});

describe("get_business_snapshot revenue card (1A)", () => {
  const summary = {
    monthToDate: { start: "2026-11-01", revenueCents: 642000, jobsDone: 41 },
    priorMonthToDate: { start: "2026-10-01", revenueCents: 544000 },
    changePercent: 18,
    weekly: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ start: `2026-10-0${n}`, cents: n * 10000 })),
    owedCents: 124000,
  };

  it("sends the metric card from village's numbers for this month", async () => {
    mockGetRevenueSummary.mockResolvedValueOnce(summary);
    const { text, ui } = normalizeToolHandlerResult(await handler({ window: "this_month" }, null));
    expect(mockGetRevenueSummary).toHaveBeenCalledWith("tenant-A");
    expect(ui).toMatchObject({
      v: 1,
      kind: "metric",
      label: "Revenue",
      periodLabel: "November so far",
      value: 642000,
      unit: "cents",
      comparison: { value: 544000, periodLabel: "October" },
      facts: [
        { label: "Owed", value: "$1,240" },
        { label: "Jobs done", value: "41" },
      ],
      open: { screen: "money" },
      quickReply: { label: "What changed?" },
    });
    expect(text).toContain("Card: revenue");
    expect(text).toContain("up 18% vs the same days of October");
    expect(text).not.toContain("Chart below");
    // Only the card's numbers: none of the last-30-days snapshot figures.
    expect(text).not.toContain("Invoice collections");
    expect(text).not.toContain("Jobs completed");
    expect(mockGetEarningsSnapshot).not.toHaveBeenCalled();
  });

  it("keeps the chart for the last 30 days (the default) without asking village", async () => {
    const { ui } = normalizeToolHandlerResult(await handler({ window: "last_30_days" }, null));
    expect(mockGetRevenueSummary).not.toHaveBeenCalled();
    expect(ui).toMatchObject({ kind: "chart" });
  });

  it("keeps the daily chart when village cannot be reached", async () => {
    const { text, ui } = normalizeToolHandlerResult(await handler({ window: "this_month" }, null));
    expect(ui).toMatchObject({ kind: "chart" });
    expect(text).toContain("Chart below");
  });

  it("keeps the chart for a week window without asking village", async () => {
    const { ui } = normalizeToolHandlerResult(await handler({ window: "this_week" }, null));
    expect(mockGetRevenueSummary).not.toHaveBeenCalled();
    expect(ui).toMatchObject({ kind: "chart" });
  });

  it("drops the comparison when nothing was collected last month", async () => {
    mockGetRevenueSummary.mockResolvedValueOnce({
      ...summary,
      priorMonthToDate: { start: "2026-10-01", revenueCents: 0 },
      changePercent: null,
    });
    const { ui } = normalizeToolHandlerResult(await handler({ window: "this_month" }, null));
    expect((ui as { comparison?: unknown }).comparison).toBeUndefined();
  });

  it("writes the card in Spanish", async () => {
    mockGetRevenueSummary.mockResolvedValueOnce(summary);
    mockLoadLanguage.mockResolvedValueOnce("es");
    const { ui } = normalizeToolHandlerResult(await handler({ window: "this_month" }, null));
    expect(ui).toMatchObject({
      label: "Ingresos",
      periodLabel: "Noviembre hasta hoy",
      comparison: { periodLabel: "octubre" },
      quickReply: { label: "¿Qué cambió?" },
    });
  });
});
