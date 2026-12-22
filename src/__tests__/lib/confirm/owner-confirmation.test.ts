import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { message: { findFirst } } }));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: vi.fn(async () => ({})),
  mergeCollectedFacts: vi.fn(),
}));

import { confirmTokenIssuedAt, ownerRepliedSince } from "@/lib/confirm/owner-confirmation";

const ctx = {
  tenantId: "tenant-A",
  conversationId: "conv-1",
  actorId: "actor-owner",
  mode: "provider_dm",
  role: "provider",
} as never;

beforeEach(() => vi.clearAllMocks());

describe("ownerRepliedSince", () => {
  it("looks for an owner message in this chat newer than the preview", async () => {
    findFirst.mockResolvedValue({ id: "m1" });
    expect(await ownerRepliedSince(ctx, 1_700_000_000_000)).toBe(true);
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        conversationId: "conv-1",
        direction: "inbound",
        authorActorId: "actor-owner",
        createdAt: { gt: new Date(1_700_000_000_000) },
      },
      select: { id: true },
    });
    findFirst.mockResolvedValue(null);
    expect(await ownerRepliedSince(ctx, 1_700_000_000_000)).toBe(false);
  });

  it("is false for a missing time", async () => {
    expect(await ownerRepliedSince(ctx, Number.NaN)).toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe("confirmTokenIssuedAt", () => {
  it("reads iat from a signed token", () => {
    const payload = Buffer.from(JSON.stringify({ iat: 123, p: "x" })).toString("base64url");
    expect(confirmTokenIssuedAt(`${payload}.sig`)).toBe(123);
    expect(confirmTokenIssuedAt("not-a-token")).toBeNull();
  });
});
