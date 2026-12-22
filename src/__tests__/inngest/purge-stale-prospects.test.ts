import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindDrafts = vi.hoisted(() => vi.fn());
const mockFindConversations = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerSignupDraft: { findMany: mockFindDrafts },
    conversation: { findMany: mockFindConversations },
  },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { createFunction: vi.fn(() => ({})) },
}));

import {
  findStaleProspectDraftIds,
  PROSPECT_RETENTION_MS,
} from "@/inngest/functions/purge-stale-prospects";

const NOW = new Date("2026-10-12T12:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("findStaleProspectDraftIds", () => {
  it("only looks at unclaimed drafts untouched for 30 days", async () => {
    mockFindDrafts.mockResolvedValue([]);
    await findStaleProspectDraftIds(NOW);
    expect(mockFindDrafts).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          claimedAt: null,
          updatedAt: { lt: new Date(NOW.getTime() - PROSPECT_RETENTION_MS) },
        },
      }),
    );
  });

  it("keeps drafts whose conversation had an inbound text since the cutoff", async () => {
    mockFindDrafts.mockResolvedValue([
      { id: "stale", conversationId: "c-quiet" },
      { id: "active", conversationId: "c-recent" },
      { id: "orphan", conversationId: null },
    ]);
    mockFindConversations.mockResolvedValue([{ id: "c-recent" }]);

    await expect(findStaleProspectDraftIds(NOW)).resolves.toEqual(["stale", "orphan"]);
  });
});
