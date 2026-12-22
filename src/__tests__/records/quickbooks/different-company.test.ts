// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { db, revoke } = vi.hoisted(() => ({
  db: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  revoke: vi.fn(),
}));
vi.mock("@/records/lib/prisma", () => ({ prisma: { quickBooksConnection: db } }));
vi.mock("@/records/lib/quickbooks/oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/quickbooks/oauth")>()),
  revokeToken: revoke,
}));

import {
  clearStalePendingGrants,
  resolveDifferentCompany,
} from "@/records/lib/quickbooks/different-company";
import { encryptQboToken } from "@/records/lib/quickbooks/token-crypto";

const NOW = new Date("2026-11-29T23:00:00Z");

const row = () => ({
  id: "conn1",
  environment: "sandbox",
  refreshTokenCiphertext: encryptQboToken("old-ref"),
  pendingRealmId: "9130000000000001",
  pendingCompanyName: "Sandbox Company US b3d5",
  pendingAccessTokenCiphertext: encryptQboToken("new-acc"),
  pendingRefreshTokenCiphertext: encryptQboToken("new-ref"),
  pendingAccessTokenExpiresAt: new Date(NOW.getTime() + 3600_000),
  pendingRefreshTokenExpiresAt: new Date(NOW.getTime() + 86400_000),
  pendingAt: new Date(NOW.getTime() - 60_000),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("QBO_TOKEN_KEY", Buffer.alloc(32, 3).toString("base64"));
  vi.stubEnv("QBO_CLIENT_ID", "c");
  vi.stubEnv("QBO_CLIENT_SECRET", "s");
  vi.stubEnv("QBO_ENVIRONMENT", "sandbox");
  revoke.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

const resolve = (choice: "previous" | "fresh") =>
  resolveDifferentCompany("p1", choice, { timezone: "America/New_York", now: NOW });

describe("A different company", () => {
  it("go back: the held grant goes back to Intuit and the live company is untouched", async () => {
    db.findUnique.mockResolvedValue(row());
    expect(await resolve("previous")).toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith(expect.anything(), "new-ref");
    const data = db.update.mock.calls[0]![0].data;
    expect(data).toMatchObject({ pendingRealmId: null, pendingRefreshTokenCiphertext: null });
    expect(data).not.toHaveProperty("realmId");
  });

  it("start fresh: the new company goes live, picks cleared, the first grant given back", async () => {
    const held = row();
    db.findUnique.mockResolvedValue(held);
    expect(await resolve("fresh")).toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith(expect.anything(), "old-ref");
    const data = db.update.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      realmId: "9130000000000001",
      companyName: "Sandbox Company US b3d5",
      refreshTokenCiphertext: held.pendingRefreshTokenCiphertext,
      status: "active",
      syncStartedAt: null,
      incomeAccountId: null,
      otherServicesItemId: null,
      pendingRealmId: null,
      syncFrom: new Date("2026-11-01T00:00:00.000Z"),
    });
  });

  it("an hour later there's nothing to answer", async () => {
    db.findUnique.mockResolvedValue({
      ...row(),
      pendingAt: new Date(NOW.getTime() - 2 * 3600_000),
    });
    expect(await resolve("fresh")).toEqual({ ok: false, reason: "none" });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("the hourly sweep gives unanswered grants back", async () => {
    db.findMany.mockResolvedValue([
      { id: "conn1", environment: "sandbox", pendingRefreshTokenCiphertext: encryptQboToken("x") },
    ]);
    expect(await clearStalePendingGrants(NOW)).toBe(1);
    expect(revoke).toHaveBeenCalledWith(expect.anything(), "x");
    expect(db.update.mock.calls[0]![0].data).toMatchObject({ pendingAt: null });
  });
});
