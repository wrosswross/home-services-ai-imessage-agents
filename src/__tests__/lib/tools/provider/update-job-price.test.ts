import { describe, expect, it, vi, beforeEach } from "vitest";

const mockUpdatePrice = vi.hoisted(() => vi.fn());
const mockResolveImplied = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/public-write", () => ({
  updateBookedJobPrice: mockUpdatePrice,
  VillageJobWriteError: class VillageJobWriteError extends Error {},
}));
vi.mock("@/lib/inbox/resolve-implied-customer", () => ({
  resolveImpliedCustomerName: mockResolveImplied,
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

import { updateJobPrice } from "@/lib/tools/provider/update-job-price";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (
  updateJobPrice as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;

function resultText(result: unknown): string {
  return normalizeToolHandlerResult(result).text;
}

describe("update_job_price tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveImplied.mockResolvedValue({ status: "named", name: "Matt Porter" });
    mockUpdatePrice.mockResolvedValue({
      bookingId: "booking-matt",
      scheduledAt: new Date("2026-10-14T09:00:00.000Z"),
      previousAmountCents: 10000,
    });
  });

  it("converts dollars to cents and reports the wall-clock job it changed", async () => {
    const text = resultText(
      await handler({ customerName: "Matt Porter", amountDollars: 400 }, {}),
    );
    expect(mockUpdatePrice).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      customerName: "Matt Porter",
      amountCents: 40000,
    });
    expect(text).toMatch(/^OK:/);
    expect(text).toContain("Oct 14 9am");
    expect(text).toContain("$400");
    expect(text).toContain("was $100");
  });

  it("asks instead of writing when the customer is ambiguous", async () => {
    mockResolveImplied.mockResolvedValue({ status: "confirm", message: "Which Matt?" });
    const text = resultText(await handler({ customerName: "Matt", amountDollars: 400 }, {}));
    expect(mockUpdatePrice).not.toHaveBeenCalled();
    expect(text).toBe("Which Matt?");
  });

  it("reports failure without claiming success", async () => {
    mockUpdatePrice.mockRejectedValue(new Error("no open booked job for Matt Porter"));
    const text = resultText(
      await handler({ customerName: "Matt Porter", amountDollars: 400 }, {}),
    );
    expect(text).not.toMatch(/^OK:/);
    expect(text).toContain("no open booked job");
  });

  it("takes tenant from ctx only", () => {
    const shape = (updateJobPrice as { parameters: { shape: Record<string, unknown> } }).parameters
      .shape;
    expect(Object.keys(shape)).toEqual(["customerName", "amountDollars"]);
  });
});
