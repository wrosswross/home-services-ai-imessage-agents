import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  actorFindUnique: vi.fn(),
  actorFindFirst: vi.fn(),
  messageFindFirst: vi.fn(),
  conversationFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: db.queryRaw,
    actor: { findUnique: db.actorFindUnique, findFirst: db.actorFindFirst },
    message: { findFirst: db.messageFindFirst },
    conversation: { findUnique: db.conversationFindUnique },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  clearUnclaimedOwnerCache,
  groupHasUnclaimedOwner,
  isHeldBackOwnerEmail,
  isHeldBackOwnerPhone,
  isTenantUnclaimed,
} from "@/lib/identity/unclaimed-owner";

const TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PHONE = "+19091000001";
const unclaimed = { has_link: true, claimed: false, last_sign_in_at: null };

beforeEach(() => {
  vi.clearAllMocks();
  clearUnclaimedOwnerCache();
  db.actorFindUnique.mockResolvedValue({ id: "actor-1", kind: "provider", tenantId: TENANT });
  db.actorFindFirst.mockResolvedValue({ id: "actor-1" });
  db.messageFindFirst.mockResolvedValue(null);
});

describe("isTenantUnclaimed", () => {
  it("holds back a Village setup until the link is used or the owner signs in", async () => {
    db.queryRaw.mockResolvedValueOnce([unclaimed]);
    await expect(isTenantUnclaimed(TENANT)).resolves.toBe(true);
    clearUnclaimedOwnerCache();
    db.queryRaw.mockResolvedValueOnce([{ ...unclaimed, claimed: true }]);
    await expect(isTenantUnclaimed(TENANT)).resolves.toBe(false);
    clearUnclaimedOwnerCache();
    db.queryRaw.mockResolvedValueOnce([{ ...unclaimed, last_sign_in_at: new Date() }]);
    await expect(isTenantUnclaimed(TENANT)).resolves.toBe(false);
  });

  it("never holds back owners who signed up on their own", async () => {
    db.queryRaw.mockResolvedValueOnce([{ has_link: false, claimed: false, last_sign_in_at: null }]);
    await expect(isTenantUnclaimed(TENANT)).resolves.toBe(false);
  });

  it("fails open, uncached, when the lookup breaks", async () => {
    db.queryRaw.mockRejectedValueOnce(new Error("relation does not exist"));
    await expect(isTenantUnclaimed(TENANT)).resolves.toBe(false);
    db.queryRaw.mockResolvedValueOnce([unclaimed]);
    await expect(isTenantUnclaimed(TENANT)).resolves.toBe(true);
  });
});

describe("isHeldBackOwnerPhone", () => {
  it("blocks an unclaimed owner who has not texted in", async () => {
    db.queryRaw.mockResolvedValue([unclaimed]);
    await expect(isHeldBackOwnerPhone(PHONE)).resolves.toBe(true);
  });

  it("lets a reply through within 24 hours of their own text", async () => {
    db.queryRaw.mockResolvedValue([unclaimed]);
    db.messageFindFirst.mockResolvedValue({ id: "inbound-1" });
    await expect(isHeldBackOwnerPhone(PHONE)).resolves.toBe(false);
    const since: Date = db.messageFindFirst.mock.calls[0]?.[0].where.createdAt.gte;
    expect(Date.now() - since.getTime()).toBeCloseTo(24 * 60 * 60 * 1000, -3);
  });

  it("ignores customers, crew and unknown numbers", async () => {
    db.actorFindUnique.mockResolvedValueOnce({ id: "a", kind: "homeowner", tenantId: null });
    await expect(isHeldBackOwnerPhone(PHONE)).resolves.toBe(false);
    db.actorFindUnique.mockResolvedValueOnce(null);
    await expect(isHeldBackOwnerPhone(PHONE)).resolves.toBe(false);
    expect(db.queryRaw).not.toHaveBeenCalled();
  });
});

describe("isHeldBackOwnerEmail", () => {
  it("blocks the unclaimed owner's login email", async () => {
    db.queryRaw.mockResolvedValueOnce([{ id: TENANT }]).mockResolvedValueOnce([unclaimed]);
    await expect(isHeldBackOwnerEmail("owner@example.com")).resolves.toBe(true);
  });

  it("does nothing for addresses that are not an owner's", async () => {
    db.queryRaw.mockResolvedValueOnce([]);
    await expect(isHeldBackOwnerEmail("customer@example.com")).resolves.toBe(false);
  });
});

describe("groupHasUnclaimedOwner", () => {
  it("blocks a group text with an unclaimed owner in it", async () => {
    db.conversationFindUnique.mockResolvedValue({
      participants: [
        { actor: { kind: "homeowner", tenantId: null } },
        { actor: { kind: "provider", tenantId: TENANT } },
      ],
    });
    db.queryRaw.mockResolvedValue([unclaimed]);
    await expect(groupHasUnclaimedOwner("group:abc")).resolves.toBe(true);
  });

  it("allows groups whose owner claimed, and unknown groups", async () => {
    db.conversationFindUnique.mockResolvedValueOnce({
      participants: [{ actor: { kind: "provider", tenantId: TENANT } }],
    });
    db.queryRaw.mockResolvedValue([{ ...unclaimed, claimed: true }]);
    await expect(groupHasUnclaimedOwner("abc")).resolves.toBe(false);
    db.conversationFindUnique.mockResolvedValueOnce(null);
    await expect(groupHasUnclaimedOwner("xyz")).resolves.toBe(false);
  });
});
