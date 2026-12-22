import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetExpenseSummary = vi.hoisted(() => vi.fn());
const mockGetNextActiveBooking = vi.hoisted(() => vi.fn());
const mockGetNextActiveBookingForCustomer = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getExpenseSummary: mockGetExpenseSummary,
  getNextActiveBooking: mockGetNextActiveBooking,
  getNextActiveBookingForCustomer: mockGetNextActiveBookingForCustomer,
  lookupCustomer: mockLookupCustomer,
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

import { getExpenseSummary as getExpenseSummaryTool } from "@/lib/tools/provider/get-expense-summary";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (
  getExpenseSummaryTool as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;

function resultText(result: unknown): string {
  return normalizeToolHandlerResult(result).text;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetNextActiveBooking.mockResolvedValue(null);
  mockGetNextActiveBookingForCustomer.mockResolvedValue(null);
  mockLookupCustomer.mockResolvedValue([]);
});

describe("get_expense_summary", () => {
  it("returns totals broken down by category and job, with tenantId from ctx", async () => {
    mockGetExpenseSummary.mockResolvedValueOnce({
      windowStart: new Date("2026-07-01"),
      windowEnd: new Date("2026-08-01"),
      totalCents: 22500,
      count: 3,
      byCategory: [
        { category: "materials", totalCents: 15000, count: 2 },
        { category: "transport", totalCents: 7500, count: 1 },
      ],
      byJob: [
        { bookingId: "b-1", customerFirstName: "Karen", customerLastName: "Smith", totalCents: 15000, count: 2 },
      ],
    });

    const result = await handler({ window: "this_month" }, null);

    expect(mockGetExpenseSummary).toHaveBeenCalledWith(
      "tenant-A",
      expect.any(Date),
      expect.any(Date),
      { bookingId: null, category: null },
    );
    const text = resultText(result);
    expect(text).toContain("$225.00");
    expect(text).toContain("materials");
    expect(text).toContain("Karen Smith");
    expect(normalizeToolHandlerResult(result).ui).toEqual(
      expect.objectContaining({
        kind: "chart",
        chartType: "pie",
        title: expect.stringContaining("Expenses by category"),
      }),
    );
  });

  it("asks for disambiguation when bookingIdentifier matches more than one customer", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      { customerProfileId: "cp-1", userId: "u-1", firstName: "Karen", lastName: "Smith",
        phone: null, email: null, city: null, state: null,
        bookingsWithThisProvider: 1, lastBookingAt: null, lastInvoiceStatus: null, clientNote: null },
      { customerProfileId: "cp-2", userId: "u-2", firstName: "Karen", lastName: "Jones",
        phone: null, email: null, city: null, state: null,
        bookingsWithThisProvider: 2, lastBookingAt: null, lastInvoiceStatus: null, clientNote: null },
    ]);

    const result = await handler({ bookingIdentifier: "Karen" }, null);

    expect(mockGetExpenseSummary).not.toHaveBeenCalled();
    const text = resultText(result);
    expect(text).toMatch(/more than one customer/i);
    expect(text).toContain("Karen Smith");
    expect(text).toContain("Karen Jones");
  });
});
