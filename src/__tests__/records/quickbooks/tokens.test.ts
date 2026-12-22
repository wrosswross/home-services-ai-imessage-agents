// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown> & { id: string };

const { store } = vi.hoisted(() => ({ store: new Map<string, Record<string, unknown>>() }));

// A tiny in-memory stand-in for the conditional updates tokens.ts relies on.
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Record<string, unknown>[]).some((c) => matches(row, c));
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { lt?: Date; not?: unknown };
      if (c.lt) return value instanceof Date && value.getTime() < c.lt.getTime();
      if ("not" in c) return value !== c.not;
    }
    return value === cond;
  });
}

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quickBooksConnection: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = store.get(where.id);
        return row ? { ...row } : null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          let count = 0;
          for (const [id, row] of store) {
            if (where.id && where.id !== id) continue;
            const { id: _id, ...rest } = where;
            void _id;
            if (!matches(row, rest)) continue;
            store.set(id, { ...row, ...data });
            count += 1;
          }
          return { count };
        },
      ),
    },
  },
}));

import {
  QboInvalidGrantError,
  QboTokenRequestError,
  type QboTokenSet,
} from "@/records/lib/quickbooks/oauth";
import { decryptQboToken, encryptQboToken } from "@/records/lib/quickbooks/token-crypto";
import { getQboAccess, QboNeedsReconnectError, QboRefreshBusyError } from "@/records/lib/quickbooks/tokens";
import type { QboAppConfig } from "@/records/lib/quickbooks/config";

const KEY = Buffer.alloc(32, 9).toString("base64");
const APP: QboAppConfig = {
  clientId: "c",
  clientSecret: "s",
  environment: "sandbox",
  redirectUri: "https://village.example.com/api/quickbooks/callback",
};
const NOW = new Date("2026-11-29T20:00:00Z");

function seed(overrides: Partial<Row> = {}) {
  store.set("conn1", {
    id: "conn1",
    realmId: "9130",
    environment: "sandbox",
    status: "active",
    accessTokenCiphertext: encryptQboToken("access-old"),
    refreshTokenCiphertext: encryptQboToken("refresh-old"),
    accessTokenExpiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
    lastRefreshedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    refreshLockId: null,
    refreshLockExpiresAt: null,
    ...overrides,
  });
}

const tokensFrom = (n: number): QboTokenSet => ({
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}`,
  accessTokenExpiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
  refreshTokenExpiresAt: new Date(NOW.getTime() + 5 * 365 * 24 * 3600 * 1000),
});

beforeEach(() => {
  store.clear();
  vi.stubEnv("QBO_TOKEN_KEY", KEY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getQboAccess", () => {
  it("uses a fresh stored token without calling Intuit", async () => {
    seed();
    const refresh = vi.fn();
    const access = await getQboAccess("conn1", { app: APP, refresh, now: () => NOW });
    expect(access.accessToken).toBe("access-old");
    expect(access.realmId).toBe("9130");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes near expiry and stores the rotated refresh token", async () => {
    seed({ accessTokenExpiresAt: new Date(NOW.getTime() + 60 * 1000) });
    const refresh = vi.fn(async () => tokensFrom(1));
    const access = await getQboAccess("conn1", { app: APP, refresh, now: () => NOW });
    expect(refresh).toHaveBeenCalledWith(APP, "refresh-old");
    expect(access.accessToken).toBe("access-1");
    const row = store.get("conn1")!;
    expect(decryptQboToken(row.refreshTokenCiphertext as string)).toBe("refresh-1");
    expect(row.refreshTokenExpiresAt).toEqual(tokensFrom(1).refreshTokenExpiresAt);
    expect(row.refreshLockId).toBeNull();
  });

  it("two refreshes at once call Intuit once; the other waits and uses the new token", async () => {
    seed({ accessTokenExpiresAt: new Date(NOW.getTime() - 1000) });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const refresh = vi.fn(async () => {
      await gate;
      return tokensFrom(2);
    });
    const sleep = vi.fn(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    const [a, b] = await Promise.all([
      getQboAccess("conn1", { app: APP, refresh, sleep, now: () => NOW }),
      getQboAccess("conn1", { app: APP, refresh, sleep, now: () => NOW }),
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(a.accessToken).toBe("access-2");
    expect(b.accessToken).toBe("access-2");
  });

  it("a slower refresh never overwrites a newer stored refresh token", async () => {
    seed({
      accessTokenExpiresAt: new Date(NOW.getTime() - 1000),
      // Someone stored a refresh after this call's start time.
      lastRefreshedAt: new Date(NOW.getTime() + 5000),
      refreshTokenCiphertext: encryptQboToken("refresh-newer"),
    });
    const refresh = vi.fn(async () => tokensFrom(3));
    await getQboAccess("conn1", { app: APP, refresh, now: () => NOW, force: true });
    const row = store.get("conn1")!;
    expect(decryptQboToken(row.refreshTokenCiphertext as string)).toBe("refresh-newer");
    expect(row.refreshLockId).toBeNull();
  });

  it("a refresh that finishes after Disconnect never writes tokens back", async () => {
    seed({ accessTokenExpiresAt: new Date(NOW.getTime() - 1000) });
    const refresh = vi.fn(async () => {
      // The owner disconnects while Intuit is answering.
      const row = store.get("conn1")!;
      store.set("conn1", {
        ...row,
        status: "disconnected",
        accessTokenCiphertext: null,
        refreshTokenCiphertext: null,
        accessTokenExpiresAt: null,
      });
      return tokensFrom(4);
    });
    await expect(
      getQboAccess("conn1", { app: APP, refresh, now: () => NOW }),
    ).rejects.toBeInstanceOf(QboNeedsReconnectError);
    expect(store.get("conn1")).toMatchObject({
      status: "disconnected",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: null,
    });
  });

  it("a refused refresh marks the connection for reconnect", async () => {
    seed({ accessTokenExpiresAt: new Date(NOW.getTime() - 1000) });
    const refresh = vi.fn(async () => {
      throw new QboInvalidGrantError();
    });
    await expect(
      getQboAccess("conn1", { app: APP, refresh, now: () => NOW }),
    ).rejects.toBeInstanceOf(QboNeedsReconnectError);
    expect(store.get("conn1")).toMatchObject({
      status: "needs_reconnect",
      statusReason: "refresh_refused",
      refreshLockId: null,
    });
  });

  it("a network failure releases the lease and stays connected", async () => {
    seed({ accessTokenExpiresAt: new Date(NOW.getTime() - 1000) });
    const refresh = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    await expect(
      getQboAccess("conn1", { app: APP, refresh, now: () => NOW }),
    ).rejects.toBeInstanceOf(QboRefreshBusyError);
    expect(store.get("conn1")).toMatchObject({ status: "active", refreshLockId: null });
  });

  it("a refused refresh keeps Intuit's intuit_tid in last_error and on the error", async () => {
    seed({ accessTokenExpiresAt: new Date(NOW.getTime() - 1000) });
    const refresh = vi.fn(async () => {
      throw new QboTokenRequestError("Token request failed (500)", 500, "tid-refresh-1");
    });
    const err = await getQboAccess("conn1", { app: APP, refresh, now: () => NOW }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QboRefreshBusyError);
    expect((err as QboRefreshBusyError).intuitTid).toBe("tid-refresh-1");
    expect(store.get("conn1")?.lastError).toBe(
      "Token request failed (500) (intuit_tid tid-refresh-1)",
    );
    expect(String(store.get("conn1")?.lastError)).not.toContain("refresh-old");
  });

  it("never sends a sandbox token to production", async () => {
    seed();
    await expect(
      getQboAccess("conn1", { app: { ...APP, environment: "production" }, now: () => NOW }),
    ).rejects.toBeInstanceOf(QboNeedsReconnectError);
    expect(store.get("conn1")?.status).toBe("needs_reconnect");
  });

  it("a disconnected connection is not usable", async () => {
    seed({ status: "disconnected", refreshTokenCiphertext: null });
    await expect(getQboAccess("conn1", { app: APP, now: () => NOW })).rejects.toBeInstanceOf(
      QboNeedsReconnectError,
    );
  });
});
