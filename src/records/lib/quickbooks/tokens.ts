import "server-only";

import { randomUUID } from "node:crypto";

import { prisma } from "@/records/lib/prisma";
import { readQboAppConfig, type QboAppConfig } from "@/records/lib/quickbooks/config";
import { intuitTidOf } from "@/records/lib/quickbooks/intuit-tid";
import { QboInvalidGrantError, refreshAccessToken, type QboTokenSet } from "@/records/lib/quickbooks/oauth";
import { decryptQboToken, encryptQboToken } from "@/records/lib/quickbooks/token-crypto";

/**
 * A usable access token for a connection, refreshing when it is within five
 * minutes of running out.
 *
 * Intuit's refresh token rotates: a refresh can answer with a new refresh
 * token, and reusing a spent one can revoke the whole grant. So only one
 * caller refreshes at a time. The caller takes a short lease on the row
 * (refresh_lock_id plus refresh_lock_expires_at, set with a conditional
 * update, so it works across serverless instances without holding a
 * database connection during Intuit's call). Everyone else waits for the
 * holder's fresh token and uses it. The response's refresh token is always
 * stored, and a slower refresh never overwrites a newer one.
 */

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const LEASE_MS = 30 * 1000;
const WAIT_STEP_MS = 400;
const WAIT_TOTAL_MS = 12 * 1000;

/** The connection needs the owner to reconnect (refused grant, disconnected, or wrong environment). */
export class QboNeedsReconnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QboNeedsReconnectError";
  }
}

/** Another refresh held the lease for too long, or Intuit didn't answer. Try again later. */
export class QboRefreshBusyError extends Error {
  /** Intuit's trace id when Intuit answered the refresh with an error. */
  readonly intuitTid: string | null;
  constructor(message = "QuickBooks token refresh is busy", intuitTid: string | null = null) {
    super(message);
    this.name = "QboRefreshBusyError";
    this.intuitTid = intuitTid;
  }
}

export type QboAccess = {
  connectionId: string;
  realmId: string;
  environment: QboAppConfig["environment"];
  accessToken: string;
};

type TokenDeps = {
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  app?: QboAppConfig | null;
  refresh?: (app: QboAppConfig, refreshToken: string) => Promise<QboTokenSet>;
};

const TOKEN_SELECT = {
  id: true,
  realmId: true,
  environment: true,
  status: true,
  accessTokenCiphertext: true,
  refreshTokenCiphertext: true,
  accessTokenExpiresAt: true,
  lastRefreshedAt: true,
} as const;

type TokenRow = {
  id: string;
  realmId: string;
  environment: QboAppConfig["environment"];
  status: string;
  accessTokenCiphertext: string | null;
  refreshTokenCiphertext: string | null;
  accessTokenExpiresAt: Date | null;
  lastRefreshedAt: Date | null;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const readRow = (connectionId: string): Promise<TokenRow | null> =>
  prisma.quickBooksConnection.findUnique({ where: { id: connectionId }, select: TOKEN_SELECT });

const fresh = (row: TokenRow, now: Date): boolean =>
  Boolean(
    row.accessTokenCiphertext &&
    row.accessTokenExpiresAt &&
    row.accessTokenExpiresAt.getTime() - now.getTime() > REFRESH_MARGIN_MS,
  );

/** Encrypted columns for a token set; exported for the callback's first save. */
export function tokenColumns(tokens: QboTokenSet) {
  return {
    accessTokenCiphertext: encryptQboToken(tokens.accessToken),
    refreshTokenCiphertext: encryptQboToken(tokens.refreshToken),
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
  };
}

/** Marks the connection as needing the owner, and drops any lease. */
export async function markQboNeedsReconnect(connectionId: string, reason: string): Promise<void> {
  await prisma.quickBooksConnection.updateMany({
    where: { id: connectionId, status: "active" },
    data: {
      status: "needs_reconnect",
      statusReason: reason.slice(0, 300),
      refreshLockId: null,
      refreshLockExpiresAt: null,
    },
  });
}

function usable(row: TokenRow, app: QboAppConfig | null): void {
  if (row.status !== "active" || !row.refreshTokenCiphertext) {
    throw new QboNeedsReconnectError("QuickBooks is not connected");
  }
  if (app && row.environment !== app.environment) {
    throw new QboNeedsReconnectError(`Connected in ${row.environment}, app is ${app.environment}`);
  }
}

/**
 * The access token to call QuickBooks with. `force` refreshes even when the
 * stored token is still good (the disconnect URL uses it to ask Intuit
 * whether the grant still stands).
 */
export async function getQboAccess(
  connectionId: string,
  options: { force?: boolean } & TokenDeps = {},
): Promise<QboAccess> {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const app = options.app === undefined ? readQboAppConfig() : options.app;
  const refresh = options.refresh ?? refreshAccessToken;

  const first = await readRow(connectionId);
  if (!first) throw new QboNeedsReconnectError("QuickBooks is not connected");
  if (app && first.status === "active" && first.environment !== app.environment) {
    await markQboNeedsReconnect(connectionId, "environment_changed");
  }
  usable(first, app);
  const access = (row: TokenRow): QboAccess => ({
    connectionId: row.id,
    realmId: row.realmId,
    environment: row.environment,
    accessToken: decryptQboToken(row.accessTokenCiphertext!),
  });
  if (!options.force && fresh(first, now())) return access(first);
  if (!app) throw new QboRefreshBusyError("QBO_CLIENT_ID or QBO_CLIENT_SECRET is not set");

  const deadline = now().getTime() + WAIT_TOTAL_MS;
  const forcedAfter = first.lastRefreshedAt?.getTime() ?? 0;
  for (;;) {
    const lockId = randomUUID();
    const startedAt = now();
    const taken = await prisma.quickBooksConnection.updateMany({
      where: {
        id: connectionId,
        status: "active",
        OR: [{ refreshLockExpiresAt: null }, { refreshLockExpiresAt: { lt: startedAt } }],
      },
      data: {
        refreshLockId: lockId,
        refreshLockExpiresAt: new Date(startedAt.getTime() + LEASE_MS),
      },
    });

    if (taken.count === 1) {
      const row = await readRow(connectionId);
      if (!row) throw new QboNeedsReconnectError("QuickBooks is not connected");
      usable(row, app);
      // Someone refreshed between our read and the lease: use theirs.
      const refreshedMeanwhile = (row.lastRefreshedAt?.getTime() ?? 0) > forcedAfter;
      if ((options.force ? refreshedMeanwhile : true) && fresh(row, now())) {
        await releaseLease(connectionId, lockId);
        return access(row);
      }
      let tokens: QboTokenSet;
      try {
        tokens = await refresh(app, decryptQboToken(row.refreshTokenCiphertext!));
      } catch (err) {
        if (err instanceof QboInvalidGrantError) {
          await markQboNeedsReconnect(connectionId, "refresh_refused");
          throw new QboNeedsReconnectError("Intuit refused the refresh token");
        }
        // last_error is read by people tracing a failure with Intuit, so it
        // keeps the trace id. The message never holds a token value.
        const intuitTid = intuitTidOf(err);
        const message = err instanceof Error ? err.message : "Token refresh failed";
        await prisma.quickBooksConnection.updateMany({
          where: { id: connectionId, refreshLockId: lockId },
          data: {
            refreshLockId: null,
            refreshLockExpiresAt: null,
            lastError: (intuitTid ? `${message} (intuit_tid ${intuitTid})` : message).slice(0, 500),
          },
        });
        throw new QboRefreshBusyError(err instanceof Error ? err.message : undefined, intuitTid);
      }
      // Always keep the latest refresh token. A refresh that started earlier
      // than the stored one (its lease ran out mid-call) never overwrites it,
      // and one that finishes after a Disconnect never writes tokens back.
      const stored = await prisma.quickBooksConnection.updateMany({
        where: {
          id: connectionId,
          status: "active",
          OR: [{ lastRefreshedAt: null }, { lastRefreshedAt: { lt: startedAt } }],
        },
        data: {
          ...tokenColumns(tokens),
          lastRefreshedAt: startedAt,
          lastError: null,
          refreshLockId: null,
          refreshLockExpiresAt: null,
        },
      });
      await releaseLease(connectionId, lockId);
      if (stored.count === 0) {
        const after = await readRow(connectionId);
        if (!after || after.status !== "active") {
          throw new QboNeedsReconnectError("QuickBooks was disconnected during refresh");
        }
      }
      return {
        connectionId: row.id,
        realmId: row.realmId,
        environment: row.environment,
        accessToken: tokens.accessToken,
      };
    }

    // Someone else holds the lease: wait for their token.
    if (now().getTime() >= deadline) throw new QboRefreshBusyError();
    await sleep(WAIT_STEP_MS);
    const row = await readRow(connectionId);
    if (!row) throw new QboNeedsReconnectError("QuickBooks is not connected");
    usable(row, app);
    const refreshedSince = (row.lastRefreshedAt?.getTime() ?? 0) > forcedAfter;
    if ((options.force ? refreshedSince : true) && fresh(row, now())) return access(row);
  }
}

async function releaseLease(connectionId: string, lockId: string): Promise<void> {
  await prisma.quickBooksConnection.updateMany({
    where: { id: connectionId, refreshLockId: lockId },
    data: { refreshLockId: null, refreshLockExpiresAt: null },
  });
}
