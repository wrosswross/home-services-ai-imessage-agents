import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockSendReviewRequest = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));
vi.mock("@/lib/provider/send-review-request", () => ({
  sendReviewRequest: mockSendReviewRequest,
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

import { sendReviewRequestTool } from "@/lib/tools/provider/send-review-request";

const handler = (
  sendReviewRequestTool as {
    handler: (i: unknown, o: unknown) => Promise<string>;
  }
).handler;

function sqlBlob(call: unknown[]): string {
  return JSON.stringify(call);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([]);
  mockSendReviewRequest.mockResolvedValue({ status: "sent", channel: "sms" });
});

describe("send_review_request job resolution", () => {
  it("asks for a booking or name when neither is provided", async () => {
    const result = await handler({}, null);
    expect(result).toMatch(/booking id or the customer name/i);
    expect(result).toMatch(/which completed job/i);
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockSendReviewRequest).not.toHaveBeenCalled();
  });

  it("asks which job when the customer name misses", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    const result = await handler({ customerName: "Zelda" }, null);
    expect(result).toMatch(/could not find a completed job for Zelda/i);
    expect(result).toMatch(/which job/i);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    expect(sqlBlob(mockQueryRaw.mock.calls[0]!)).toMatch(/Zelda/i);
    expect(mockSendReviewRequest).not.toHaveBeenCalled();
  });

  it("does not query most recent completed without a name", async () => {
    await handler({}, null);
    expect(mockQueryRaw).not.toHaveBeenCalled();

    mockQueryRaw.mockResolvedValueOnce([]);
    await handler({ customerName: "Nobody" }, null);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const blob = sqlBlob(mockQueryRaw.mock.calls[0]!);
    expect(blob).toMatch(/Nobody/);
    expect(blob).toMatch(/ILIKE/i);
    expect(blob).not.toMatch(/SELECT id FROM public.bookings/i);
  });

  it("sends when bookingId is provided without a name lookup", async () => {
    const bookingId = "11111111-1111-4111-8111-111111111111";
    const result = await handler({ bookingId }, null);
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockSendReviewRequest).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-A", bookingId }),
    );
    expect(result).toContain("Review request accepted");
  });
});
