import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetRecent = vi.hoisted(() => vi.fn());
const mockGetStats = vi.hoisted(() => vi.fn());
const mockUndoWrite = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getMostRecentImportBatch: mockGetRecent,
  getImportBatchRowStats: mockGetStats,
}));
vi.mock("@/lib/provider/public-write", () => ({ undoImport: mockUndoWrite }));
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
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

import { undoImport } from "@/lib/tools/provider/undo-import";

const handler = (
  undoImport as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockGetRecent.mockResolvedValue({
    id: "batch-1",
    filename: "customers.csv",
    createdAt: new Date(),
    rowCounts: {},
  });
  mockGetStats.mockResolvedValue({ customers: 3, bookings: 5 });
});

describe("undo_import", () => {
  it("previews the most recent import without deleting when unconfirmed", async () => {
    const result = await handler({ confirmed: false }, null);

    expect(mockUndoWrite).not.toHaveBeenCalled();
    expect(result).toMatch(/3 imported customer/i);
    expect(result).toMatch(/5 imported job/i);
    expect(result).toMatch(/customers\.csv/);
  });

  it("deletes batch rows when confirmed", async () => {
    mockUndoWrite.mockResolvedValue({
      bookingsDeleted: 5,
      bookingsKept: 0,
      customersDeleted: 3,
      customersKept: 0,
    });

    const result = await handler({ confirmed: true }, null);

    expect(mockUndoWrite).toHaveBeenCalledWith("tenant-A", "batch-1");
    expect(result).toMatch(/removed 3 customer/i);
  });

  it("reports when there is no import to undo", async () => {
    mockGetRecent.mockResolvedValue(null);
    const result = await handler({ confirmed: false }, null);
    expect(result).toMatch(/couldn't find an import/i);
  });
});
