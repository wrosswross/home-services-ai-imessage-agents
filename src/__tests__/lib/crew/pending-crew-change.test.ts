import { beforeEach, describe, expect, it, vi } from "vitest";

const facts = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const mockFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: async () => facts.value,
  mergeCollectedFacts: async (_id: string, patch: Record<string, unknown>) => {
    facts.value = { ...facts.value, ...patch };
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { message: { findFirst: mockFindFirst } },
}));

import {
  checkCrewChangeConfirm,
  clearCrewChangePreview,
  recordCrewChangePreview,
} from "@/lib/crew/pending-crew-change";

const PREVIEW_AT = new Date("2026-10-21T15:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  facts.value = {};
});

describe("pending crew change guard", () => {
  it("needs a newer inbound message from the owner than the preview", async () => {
    await recordCrewChangePreview({
      conversationId: "conv-1",
      action: "mark_paid",
      confirmCode: "ABC-1234567890",
      now: PREVIEW_AT,
    });

    mockFindFirst.mockResolvedValueOnce(null);
    const sameTurn = await checkCrewChangeConfirm({
      conversationId: "conv-1",
      ownerActorId: "owner-1",
      action: "mark_paid",
      confirmCode: "abc-1234567890",
    });
    expect(sameTurn).toEqual({ ok: false, reason: "no_reply_yet" });
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: {
        conversationId: "conv-1",
        direction: "inbound",
        authorActorId: "owner-1",
        createdAt: { gt: PREVIEW_AT },
      },
      select: { id: true },
    });

    mockFindFirst.mockResolvedValueOnce({ id: "msg-yes" });
    const afterReply = await checkCrewChangeConfirm({
      conversationId: "conv-1",
      ownerActorId: "owner-1",
      action: "mark_paid",
      confirmCode: "abc-1234567890",
    });
    expect(afterReply).toEqual({ ok: true });
  });

  it("rejects a different action or code, and nothing after clearing", async () => {
    await recordCrewChangePreview({
      conversationId: "conv-1",
      action: "assign",
      confirmCode: "abc-1234567890",
    });
    expect(
      await checkCrewChangeConfirm({
        conversationId: "conv-1",
        ownerActorId: "owner-1",
        action: "unassign",
        confirmCode: "abc-1234567890",
      }),
    ).toEqual({ ok: false, reason: "different_preview" });

    await clearCrewChangePreview("conv-1");
    expect(
      await checkCrewChangeConfirm({
        conversationId: "conv-1",
        ownerActorId: "owner-1",
        action: "assign",
        confirmCode: "abc-1234567890",
      }),
    ).toEqual({ ok: false, reason: "no_preview" });
    expect(mockFindFirst).not.toHaveBeenCalled();
  });
});
