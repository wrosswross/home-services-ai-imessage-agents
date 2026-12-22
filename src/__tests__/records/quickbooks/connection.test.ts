// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  db,
  companyName,
  companyNameWithToken,
  getAccess,
  revoke,
  revokeWithOutcome,
  links,
  events,
} = vi.hoisted(() => ({
  links: { count: vi.fn(), findUnique: vi.fn() },
  events: { findMany: vi.fn() },
  companyNameWithToken: vi.fn(),
  db: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  companyName: vi.fn(),
  getAccess: vi.fn(),
  revoke: vi.fn(),
  revokeWithOutcome: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { quickBooksConnection: db, quickBooksLink: links, quickBooksSyncEvent: events },
}));
vi.mock("@/records/lib/quickbooks/api", () => ({
  fetchQboCompanyInfo: companyName,
  fetchQboCompanyNameWithToken: companyNameWithToken,
}));
vi.mock("@/records/lib/quickbooks/oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/quickbooks/oauth")>()),
  revokeToken: revoke,
  revokeTokenWithOutcome: revokeWithOutcome,
}));
vi.mock("@/records/lib/quickbooks/tokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/quickbooks/tokens")>()),
  getQboAccess: getAccess,
}));

import {
  confirmIntuitDisconnect,
  disconnectQuickBooks,
  getQuickBooksView,
  revokeQuickBooksForDeletedAccount,
  saveConnectionFromCallback,
} from "@/records/lib/quickbooks/connection";
import { decryptQboToken, encryptQboToken } from "@/records/lib/quickbooks/token-crypto";
import { QboNeedsReconnectError, QboRefreshBusyError } from "@/records/lib/quickbooks/tokens";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const NOW = new Date("2026-11-23T15:00:00Z");
const TOKENS = {
  accessToken: "acc",
  refreshToken: "ref",
  accessTokenExpiresAt: new Date(NOW.getTime() + 3600_000),
  refreshTokenExpiresAt: new Date(NOW.getTime() + 100 * 24 * 3600_000),
};

const save = () =>
  saveConnectionFromCallback({
    providerProfileId: PROFILE,
    userId: "u1",
    realmId: "9130",
    environment: "sandbox",
    tokens: TOKENS,
    timezone: "America/New_York",
    now: NOW,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("QBO_TOKEN_KEY", Buffer.alloc(32, 3).toString("base64"));
  vi.stubEnv("QBO_CLIENT_ID", "c");
  vi.stubEnv("QBO_CLIENT_SECRET", "s");
  vi.stubEnv("QBO_ENVIRONMENT", "sandbox");
  db.findFirst.mockResolvedValue(null);
  db.create.mockResolvedValue({ id: "conn1" });
  companyName.mockResolvedValue({ name: "Ridgeline Outdoor Services LLC", country: "US" });
  companyNameWithToken.mockResolvedValue("Ridgeline Holdings LLC");
  links.count.mockResolvedValue(0);
  events.findMany.mockResolvedValue([]);
});

afterEach(() => vi.unstubAllEnvs());

describe("saveConnectionFromCallback", () => {
  it("a first connect stores encrypted tokens and sends from the 1st of this month", async () => {
    db.findUnique.mockResolvedValue(null);
    expect(await save()).toEqual({ ok: true, connectionId: "conn1", companyChanged: false });
    const data = db.create.mock.calls[0]![0].data;
    expect(data.realmId).toBe("9130");
    expect(data.environment).toBe("sandbox");
    expect(data.accessTokenCiphertext).not.toContain("acc");
    expect(decryptQboToken(data.refreshTokenCiphertext)).toBe("ref");
    expect(data.refreshTokenExpiresAt).toEqual(TOKENS.refreshTokenExpiresAt);
    expect(data.syncFrom).toEqual(new Date("2026-11-01T00:00:00.000Z"));
    expect(db.update).toHaveBeenCalledWith({
      where: { id: "conn1" },
      data: { companyName: "Ridgeline Outdoor Services LLC", companyCountry: "US" },
    });
  });

  it("keeps the company's country with its name, for the tax code on invoice lines", async () => {
    db.findUnique.mockResolvedValue(null);
    companyName.mockResolvedValue({ name: null, country: "CA" });
    await save();
    expect(companyName).toHaveBeenCalledWith("conn1", "9130");
    expect(db.update).toHaveBeenCalledWith({
      where: { id: "conn1" },
      data: { companyCountry: "CA" },
    });
  });

  it("keeps a company with no Country as read, so the invoice pass doesn't read it every hour", async () => {
    db.findUnique.mockResolvedValue(null);
    companyName.mockResolvedValue({ name: "Ridgeline", country: null });
    await save();
    expect(db.update).toHaveBeenCalledWith({
      where: { id: "conn1" },
      data: { companyName: "Ridgeline", companyCountry: "" },
    });
  });

  it("reconnecting the same company keeps the picks and the send-from date", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      realmId: "9130",
      environment: "sandbox",
      syncFrom: new Date("2026-10-01T00:00:00Z"),
    });
    expect(await save()).toMatchObject({ ok: true, companyChanged: false });
    const data = db.update.mock.calls[0]![0].data;
    expect(data.status).toBe("active");
    expect(data.disconnectedAt).toBeNull();
    expect(data.syncFrom).toEqual(new Date("2026-10-01T00:00:00Z"));
    expect(data).not.toHaveProperty("depositAccountId");
    expect(data).not.toHaveProperty("syncStartedAt");
  });

  it("a different company starts fresh: picks cleared, confirm screen again", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      realmId: "1111",
      environment: "sandbox",
      syncFrom: new Date("2026-10-01T00:00:00Z"),
    });
    expect(await save()).toMatchObject({ ok: true, companyChanged: true });
    const data = db.update.mock.calls[0]![0].data;
    expect(data.realmId).toBe("9130");
    expect(data.syncStartedAt).toBeNull();
    expect(data.depositAccountId).toBeNull();
    expect(data.incomeAccountId).toBeNull();
    expect(data.companyName).toBeNull();
    expect(data.syncFrom).toEqual(new Date("2026-11-01T00:00:00.000Z"));
  });

  it("a different company after Village sent to the first: held, and the owner is asked", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      realmId: "1111",
      environment: "sandbox",
      syncFrom: new Date("2026-10-01T00:00:00Z"),
      syncStartedAt: new Date("2026-11-02T00:00:00Z"),
    });
    expect(await save()).toEqual({
      ok: true,
      connectionId: "conn1",
      companyChanged: false,
      held: true,
    });
    // The live company is left as it is; only the pending columns are written.
    const writes = db.update.mock.calls.map((c) => c[0].data);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      pendingRealmId: "9130",
      pendingCompanyName: "Ridgeline Holdings LLC",
      pendingAt: NOW,
    });
    expect(writes[0]).not.toHaveProperty("realmId");
    expect(decryptQboToken(writes[0].pendingRefreshTokenCiphertext)).toBe("ref");
  });

  it("a different company with only matches (not started yet) is asked too", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      realmId: "1111",
      environment: "sandbox",
      syncFrom: null,
      syncStartedAt: null,
    });
    links.count.mockResolvedValue(3);
    expect(await save()).toMatchObject({ held: true });
  });

  it("one QuickBooks company feeds one Village business", async () => {
    db.findFirst.mockResolvedValue({ id: "elsewhere" });
    expect(await save()).toEqual({ ok: false, reason: "company_taken" });
    expect(db.create).not.toHaveBeenCalled();
  });

  it("a failed company name read still connects", async () => {
    db.findUnique.mockResolvedValue(null);
    companyName.mockRejectedValue(new Error("503"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await save()).toMatchObject({ ok: true });
  });
});

describe("getQuickBooksView", () => {
  it("maps rows to the four screen states", async () => {
    db.findUnique.mockResolvedValueOnce(null);
    expect((await getQuickBooksView(PROFILE)).state).toBe("not_connected");
    const base = {
      status: "active",
      companyName: "Ridgeline",
      syncFrom: new Date("2026-11-01T00:00:00Z"),
      syncStartedAt: null,
      depositAccountId: null,
      depositAccountName: null,
      incomeAccountId: "79",
      incomeAccountName: "Services",
      connectedAt: NOW,
      disconnectedAt: null,
      updatedAt: NOW,
    };
    db.findUnique.mockResolvedValueOnce(base);
    expect(await getQuickBooksView(PROFILE)).toMatchObject({
      state: "confirm",
      syncFrom: "2026-11-01",
      incomeAccount: { id: "79", name: "Services" },
      depositAccount: null,
    });
    db.findUnique.mockResolvedValueOnce({ ...base, syncStartedAt: NOW });
    expect((await getQuickBooksView(PROFILE)).state).toBe("connected");
    db.findUnique.mockResolvedValueOnce({ ...base, status: "needs_reconnect" });
    expect(await getQuickBooksView(PROFILE)).toMatchObject({
      state: "reconnect",
      stoppedAt: NOW.toISOString(),
    });
  });

  it("a held company shows A different company for an hour, then no longer", async () => {
    const row = {
      id: "conn1",
      realmId: "1111",
      status: "needs_reconnect",
      companyName: "Ridgeline Outdoor Services LLC",
      syncFrom: null,
      syncStartedAt: NOW,
      depositAccountId: null,
      depositAccountName: null,
      incomeAccountId: null,
      incomeAccountName: null,
      connectedAt: NOW,
      disconnectedAt: null,
      updatedAt: NOW,
      pendingCompanyName: "Ridgeline Holdings LLC",
      pendingAt: NOW,
    };
    db.findUnique.mockResolvedValueOnce(row);
    expect(await getQuickBooksView(PROFILE, new Date(NOW.getTime() + 60_000))).toMatchObject({
      state: "different_company",
      companyName: "Ridgeline Outdoor Services LLC",
      pendingCompanyName: "Ridgeline Holdings LLC",
    });
    db.findUnique.mockResolvedValueOnce(row);
    expect((await getQuickBooksView(PROFILE, new Date(NOW.getTime() + 2 * 3600_000))).state).toBe(
      "reconnect",
    );
  });

  it("connected: counts customers waiting for the owner's pick", async () => {
    db.findUnique.mockResolvedValueOnce({
      id: "conn1",
      realmId: "1111",
      status: "active",
      companyName: "R",
      syncFrom: null,
      syncStartedAt: NOW,
      depositAccountId: null,
      depositAccountName: null,
      incomeAccountId: null,
      incomeAccountName: null,
      connectedAt: NOW,
      disconnectedAt: null,
      updatedAt: NOW,
      pendingCompanyName: null,
      pendingAt: null,
    });
    events.findMany.mockResolvedValueOnce([{ villageId: "a" }, { villageId: "b" }]);
    links.count.mockResolvedValueOnce(1);
    expect((await getQuickBooksView(PROFILE)).customersToCheck).toBe(1);
    expect(events.findMany.mock.calls[0]![0].where).toMatchObject({
      status: "needs_owner",
      errorCode: "two_matches",
      createdAt: { gte: NOW },
    });
  });
});

describe("disconnectQuickBooks", () => {
  it("revokes the refresh token at Intuit, then forgets the tokens", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      refreshTokenCiphertext: encryptQboToken("ref"),
      environment: "sandbox",
    });
    revoke.mockResolvedValue(true);
    expect(await disconnectQuickBooks(PROFILE, NOW)).toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ clientId: "c" }), "ref");
    expect(db.update.mock.calls[0]![0].data).toMatchObject({
      status: "disconnected",
      accessTokenCiphertext: null,
      refreshTokenCiphertext: null,
      disconnectedAt: NOW,
    });
  });

  it("gives a held different-company grant back too, and clears it", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      refreshTokenCiphertext: encryptQboToken("ref"),
      pendingRefreshTokenCiphertext: encryptQboToken("held"),
      environment: "sandbox",
    });
    revoke.mockResolvedValue(true);
    expect(await disconnectQuickBooks(PROFILE, NOW)).toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ clientId: "c" }), "held");
    expect(db.update.mock.calls[0]![0].data).toMatchObject({
      pendingRefreshTokenCiphertext: null,
      pendingAccessTokenCiphertext: null,
      pendingAt: null,
    });
  });

  it("leaves everything as it is when Intuit can't be reached", async () => {
    db.findUnique.mockResolvedValue({
      id: "conn1",
      refreshTokenCiphertext: encryptQboToken("ref"),
      environment: "sandbox",
    });
    revoke.mockResolvedValue(false);
    expect(await disconnectQuickBooks(PROFILE, NOW)).toEqual({
      ok: false,
      reason: "revoke_failed",
    });
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe("confirmIntuitDisconnect", () => {
  it("marks disconnected only when Intuit refuses the grant", async () => {
    db.findMany.mockResolvedValue([
      { id: "gone", lastRefreshedAt: null },
      { id: "alive", lastRefreshedAt: null },
      { id: "flaky", lastRefreshedAt: null },
    ]);
    getAccess.mockImplementation(async (id: string) => {
      if (id === "gone") throw new QboNeedsReconnectError("refused");
      if (id === "flaky") throw new QboRefreshBusyError();
      return { accessToken: "a" };
    });
    expect(
      await confirmIntuitDisconnect({ realmId: "9130", providerProfileId: null, now: NOW }),
    ).toBe(1);
    expect(getAccess).toHaveBeenCalledWith("gone", { force: true });
    expect(db.updateMany).toHaveBeenCalledTimes(1);
    expect(db.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "gone" },
      data: { status: "disconnected", statusReason: "disconnected_in_quickbooks" },
    });
  });

  it("asks Intuit at most once a minute per connection, and needs a realm or a business", async () => {
    db.findMany.mockResolvedValue([
      { id: "c1", lastRefreshedAt: new Date(NOW.getTime() - 10_000) },
    ]);
    expect(
      await confirmIntuitDisconnect({ realmId: "9130", providerProfileId: null, now: NOW }),
    ).toBe(0);
    expect(getAccess).not.toHaveBeenCalled();
    expect(await confirmIntuitDisconnect({ realmId: null, providerProfileId: null })).toBe(0);
  });
});

describe("confirmIntuitDisconnect logging", () => {
  it("keeps Intuit's intuit_tid when the check can't tell", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.findMany.mockResolvedValue([{ id: "flaky", lastRefreshedAt: null }]);
    getAccess.mockRejectedValue(
      new QboRefreshBusyError("Token request failed (503)", "tid-check-1"),
    );
    expect(
      await confirmIntuitDisconnect({ realmId: "9130", providerProfileId: null, now: NOW }),
    ).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "[quickbooks] disconnect check failed",
      expect.objectContaining({ connectionId: "flaky", intuitTid: "tid-check-1" }),
    );
    expect(db.updateMany).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("revokeQuickBooksForDeletedAccount", () => {
  it("revokes the live grant and a held one at Intuit, with the same app keys", async () => {
    db.findUnique.mockResolvedValue({
      refreshTokenCiphertext: encryptQboToken("ref"),
      pendingRefreshTokenCiphertext: encryptQboToken("held"),
      environment: "sandbox",
    });
    revokeWithOutcome.mockResolvedValue({ ok: true, status: 200, intuitTid: "t" });
    await revokeQuickBooksForDeletedAccount(PROFILE);
    expect(db.findUnique.mock.calls[0]![0].where).toEqual({ providerProfileId: PROFILE });
    expect(revokeWithOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "c" }),
      "ref",
    );
    expect(revokeWithOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "c" }),
      "held",
    );
  });

  it("no connection: nothing is sent to Intuit", async () => {
    db.findUnique.mockResolvedValue(null);
    await revokeQuickBooksForDeletedAccount(PROFILE);
    expect(revokeWithOutcome).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("skips a grant from the other environment, like Disconnect", async () => {
    db.findUnique.mockResolvedValue({
      refreshTokenCiphertext: encryptQboToken("ref"),
      pendingRefreshTokenCiphertext: null,
      environment: "production",
    });
    await revokeQuickBooksForDeletedAccount(PROFILE);
    expect(revokeWithOutcome).not.toHaveBeenCalled();
  });

  it("reports a stored grant it can't revoke instead of dropping it silently", async () => {
    db.findUnique.mockResolvedValue({
      refreshTokenCiphertext: "not-a-real-ciphertext",
      pendingRefreshTokenCiphertext: null,
      environment: "sandbox",
    });
    await expect(revokeQuickBooksForDeletedAccount(PROFILE)).rejects.toThrow(
      /QuickBooks revoke failed/,
    );
    expect(revokeWithOutcome).not.toHaveBeenCalled();
  });

  it("throws with Intuit's intuit_tid when Intuit doesn't confirm", async () => {
    db.findUnique.mockResolvedValue({
      refreshTokenCiphertext: encryptQboToken("ref"),
      pendingRefreshTokenCiphertext: null,
      environment: "sandbox",
    });
    revokeWithOutcome.mockResolvedValue({ ok: false, status: 503, intuitTid: "tid-revoke-1" });
    const err = await revokeQuickBooksForDeletedAccount(PROFILE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { intuitTid?: string }).intuitTid).toBe("tid-revoke-1");
    expect((err as Error).message).not.toContain("ref");
  });
});
