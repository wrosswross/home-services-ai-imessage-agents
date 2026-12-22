import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: { findMany: mockFindMany },
  },
}));

import { listRecentCompletions } from "@/lib/inbox/needs-you";
import { RECENT_COMPLETION_STATUSES } from "@/lib/inbox/task-lifecycle";

const TENANT = "11111111-1111-4111-8111-111111111111";

function completionRow(over: Record<string, unknown> = {}) {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    kind: "quote_requested",
    status: "awaiting_outcome",
    title: "Quote sent to Sarah",
    resolvedAt: new Date("2026-08-29T16:00:00.000Z"),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
});

describe("listRecentCompletions", () => {
  it("queries awaiting_outcome and resolved with an index-compatible filter, order, and limit", async () => {
    await listRecentCompletions(TENANT);

    expect(RECENT_COMPLETION_STATUSES).toEqual(["awaiting_outcome", "resolved"]);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT,
        status: { in: ["awaiting_outcome", "resolved"] },
        resolvedAt: { not: null },
      },
      orderBy: { resolvedAt: "desc" },
      take: 5,
      select: {
        id: true,
        kind: true,
        status: true,
        title: true,
        resolvedAt: true,
      },
    });
  });

  it("honors an explicit limit", async () => {
    await listRecentCompletions(TENANT, 2);

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2 }),
    );
  });

  it("returns awaiting_outcome and resolved rows as completions", async () => {
    mockFindMany.mockResolvedValueOnce([
      completionRow({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        status: "awaiting_outcome",
        resolvedAt: new Date("2026-08-29T17:00:00.000Z"),
      }),
      completionRow({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        kind: "confirm_send",
        status: "resolved",
        title: "Invoice sent to Maya",
        resolvedAt: new Date("2026-08-29T16:00:00.000Z"),
      }),
    ]);

    await expect(listRecentCompletions(TENANT)).resolves.toEqual([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        kind: "quote_requested",
        status: "awaiting_outcome",
        title: "Quote sent to Sarah",
        completedAt: "2026-08-29T17:00:00.000Z",
      },
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        kind: "confirm_send",
        status: "resolved",
        title: "Invoice sent to Maya",
        completedAt: "2026-08-29T16:00:00.000Z",
      },
    ]);
  });

  it("drops dismissed, open, and processing rows, and any completion missing resolvedAt", async () => {
    mockFindMany.mockResolvedValueOnce([
      completionRow({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        status: "awaiting_outcome",
      }),
      completionRow({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        status: "open",
        title: "Still open",
      }),
      completionRow({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        status: "processing",
        title: "In flight",
      }),
      completionRow({
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        status: "dismissed",
        title: "Dismissed",
      }),
      completionRow({
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        status: "resolved",
        title: "Resolved without timestamp",
        resolvedAt: null,
      }),
    ]);

    await expect(listRecentCompletions(TENANT)).resolves.toEqual([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        kind: "quote_requested",
        status: "awaiting_outcome",
        title: "Quote sent to Sarah",
        completedAt: "2026-08-29T16:00:00.000Z",
      },
    ]);
  });

  it("does not attach a receipt; latest typed receipt lives on task detail", async () => {
    mockFindMany.mockResolvedValueOnce([completionRow()]);

    const [row] = await listRecentCompletions(TENANT);
    expect(row).toEqual({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      kind: "quote_requested",
      status: "awaiting_outcome",
      title: "Quote sent to Sarah",
      completedAt: "2026-08-29T16:00:00.000Z",
    });
    expect(row).not.toHaveProperty("receipt");
  });
});
