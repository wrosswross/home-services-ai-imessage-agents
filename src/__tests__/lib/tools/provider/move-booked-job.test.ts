import { describe, expect, it, vi, beforeEach } from "vitest";

const mockFindMovable = vi.hoisted(() => vi.fn());
const mockMoveBookedJob = vi.hoisted(() => vi.fn());
const mockResolveImplied = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/public-write", () => ({
  findMovableBooking: mockFindMovable,
  moveBookedJob: mockMoveBookedJob,
  VillageJobWriteError: class VillageJobWriteError extends Error {},
}));
vi.mock("@/lib/inbox/resolve-implied-customer", () => ({
  resolveImpliedCustomerName: mockResolveImplied,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn().mockResolvedValue({ state: "GA" }),
}));
vi.mock("@/lib/scheduling/timezone", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduling/timezone")>()),
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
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

import { moveBookedJob } from "@/lib/tools/provider/move-booked-job";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (
  moveBookedJob as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;

function resultText(result: unknown): string {
  return normalizeToolHandlerResult(result).text;
}

describe("moveBookedJob tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveImplied.mockResolvedValue({ status: "named", name: "David Brown" });
    mockFindMovable.mockResolvedValue({
      id: "david-booking",
      scheduledAt: new Date("2026-09-14T11:00:00.000Z"),
      durationMinutes: 60,
    });
    mockMoveBookedJob.mockResolvedValue({
      bookingId: "david-booking",
      newStartLabel: "2026-09-14T11:30:00Z",
      inviteUpdated: false,
    });
  });

  it("slides the named customer's job by offsetMinutes", async function slidesByOffset() {
    const text = resultText(
      await handler({ customerName: "David Brown", offsetMinutes: 30 }, {}),
    );
    expect(mockFindMovable).toHaveBeenCalledWith("tenant-A", "David Brown");
    expect(mockMoveBookedJob).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      customerName: "David Brown",
      scheduledAt: new Date("2026-09-14T11:30:00.000Z"),
      durationMinutes: 60,
      confirmUnusual: false,
      acceptedConsent: false,
    });
    expect(text).toMatch(/^OK:/);
    expect(text).toContain("David Brown");
  });

  it("stores an exact new time as the provider's clock face", async function exactTime() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-10T12:00:00.000Z"));
    try {
      await handler(
        { customerName: "David Brown", startIso: "2026-09-14T15:00:00-04:00" },
        {},
      );
    } finally {
      vi.useRealTimers();
    }
    expect(mockMoveBookedJob).toHaveBeenCalledWith(
      expect.objectContaining({ scheduledAt: new Date("2026-09-14T15:00:00.000Z") }),
    );
  });

  it("returns a prompt when that customer has no upcoming job", async function missingJob() {
    mockFindMovable.mockResolvedValue(null);
    const text = resultText(
      await handler({ customerName: "David Brown", offsetMinutes: 30 }, {}),
    );
    expect(mockMoveBookedJob).not.toHaveBeenCalled();
    expect(text).toMatch(/could not find an upcoming booked job/i);
  });
});
