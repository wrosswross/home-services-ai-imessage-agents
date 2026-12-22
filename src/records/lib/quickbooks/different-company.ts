import "server-only";

import { prisma } from "@/records/lib/prisma";
import { COMPANY_SCOPED_RESET } from "@/records/lib/quickbooks/company-reset";
import { readQboAppConfig, type QboEnvironment } from "@/records/lib/quickbooks/config";
import { revokeToken, type QboTokenSet } from "@/records/lib/quickbooks/oauth";
import { dateKeyToDate, defaultSyncFrom } from "@/records/lib/quickbooks/picks";
import { decryptQboToken, encryptQboToken } from "@/records/lib/quickbooks/token-crypto";

/**
 * "A different company": when the owner picks another
 * QuickBooks company on Intuit's page and Village already sent to (or
 * matched with) the first one, the new grant is held and the owner asks
 * once: go back and pick the first company, or start fresh with the new one.
 * The same company never asks and keeps every match and account.
 *
 * A held grant lasts an hour. After that the hourly QuickBooks sweep gives
 * it back to Intuit, so nothing stays granted that nobody answered for.
 */

export const PENDING_TTL_MS = 60 * 60 * 1000;

export const PENDING_CLEARED = {
  pendingRealmId: null,
  pendingCompanyName: null,
  pendingAccessTokenCiphertext: null,
  pendingRefreshTokenCiphertext: null,
  pendingAccessTokenExpiresAt: null,
  pendingRefreshTokenExpiresAt: null,
  pendingAt: null,
} as const;

export const isPendingFresh = (pendingAt: Date | null, now: Date): boolean =>
  Boolean(pendingAt && now.getTime() - pendingAt.getTime() < PENDING_TTL_MS);

/** True when switching company would drop something: sending started, or a match exists. */
export async function hasCompanyWork(connection: {
  id: string;
  realmId: string;
  syncStartedAt: Date | null;
}): Promise<boolean> {
  if (connection.syncStartedAt) return true;
  const links = await prisma.quickBooksLink.count({
    where: { connectionId: connection.id, realmId: connection.realmId },
  });
  return links > 0;
}

async function revokeCiphertext(
  ciphertext: string | null,
  environment: QboEnvironment,
): Promise<boolean> {
  if (!ciphertext) return true;
  const app = readQboAppConfig();
  if (!app || app.environment !== environment) return true;
  let token: string;
  try {
    token = decryptQboToken(ciphertext);
  } catch {
    return true;
  }
  return revokeToken(app, token);
}

/** Holds Intuit's answer for another company until the owner picks. */
export async function holdDifferentCompany(input: {
  connectionId: string;
  realmId: string;
  companyName: string | null;
  tokens: QboTokenSet;
  now: Date;
}): Promise<void> {
  const row = await prisma.quickBooksConnection.findUnique({
    where: { id: input.connectionId },
    select: { pendingRefreshTokenCiphertext: true, environment: true },
  });
  if (row?.pendingRefreshTokenCiphertext) {
    await revokeCiphertext(row.pendingRefreshTokenCiphertext, row.environment);
  }
  await prisma.quickBooksConnection.update({
    where: { id: input.connectionId },
    data: {
      pendingRealmId: input.realmId,
      pendingCompanyName: input.companyName,
      pendingAccessTokenCiphertext: encryptQboToken(input.tokens.accessToken),
      pendingRefreshTokenCiphertext: encryptQboToken(input.tokens.refreshToken),
      pendingAccessTokenExpiresAt: input.tokens.accessTokenExpiresAt,
      pendingRefreshTokenExpiresAt: input.tokens.refreshTokenExpiresAt,
      pendingAt: input.now,
    },
  });
}

export type DifferentCompanyChoice = "previous" | "fresh";

export type ResolveResult = { ok: true } | { ok: false; reason: "none" };

/**
 * The owner's answer. "previous" gives the held grant back (the screen then
 * opens Intuit's page again to pick the first company). "fresh" makes the
 * new company the live one: picks and the send-from date start over and the
 * confirm screen shows again. The first company's matches stay stored under
 * its realm, so going back to it later keeps them.
 */
export async function resolveDifferentCompany(
  providerProfileId: string,
  choice: DifferentCompanyChoice,
  options: { timezone: string; now?: Date },
): Promise<ResolveResult> {
  const now = options.now ?? new Date();
  const row = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId },
    select: {
      id: true,
      environment: true,
      refreshTokenCiphertext: true,
      pendingRealmId: true,
      pendingCompanyName: true,
      pendingAccessTokenCiphertext: true,
      pendingRefreshTokenCiphertext: true,
      pendingAccessTokenExpiresAt: true,
      pendingRefreshTokenExpiresAt: true,
      pendingAt: true,
    },
  });
  if (
    !row?.pendingRealmId ||
    !row.pendingRefreshTokenCiphertext ||
    !isPendingFresh(row.pendingAt, now)
  ) {
    return { ok: false, reason: "none" };
  }

  if (choice === "previous") {
    await revokeCiphertext(row.pendingRefreshTokenCiphertext, row.environment);
    await prisma.quickBooksConnection.update({ where: { id: row.id }, data: PENDING_CLEARED });
    return { ok: true };
  }

  // The first company's grant isn't needed any more: give it back (best effort).
  await revokeCiphertext(row.refreshTokenCiphertext, row.environment);
  await prisma.quickBooksConnection.update({
    where: { id: row.id },
    data: {
      ...COMPANY_SCOPED_RESET,
      ...PENDING_CLEARED,
      realmId: row.pendingRealmId,
      companyName: row.pendingCompanyName,
      accessTokenCiphertext: row.pendingAccessTokenCiphertext,
      refreshTokenCiphertext: row.pendingRefreshTokenCiphertext,
      accessTokenExpiresAt: row.pendingAccessTokenExpiresAt,
      refreshTokenExpiresAt: row.pendingRefreshTokenExpiresAt,
      lastRefreshedAt: row.pendingAt,
      refreshLockId: null,
      refreshLockExpiresAt: null,
      status: "active",
      statusReason: null,
      lastError: null,
      disconnectedAt: null,
      connectedAt: now,
      syncFrom: dateKeyToDate(defaultSyncFrom(now, options.timezone)),
    },
  });
  return { ok: true };
}

/** The hourly sweep: held grants nobody answered for go back to Intuit. */
export async function clearStalePendingGrants(now: Date = new Date()): Promise<number> {
  const rows = await prisma.quickBooksConnection.findMany({
    where: { pendingAt: { lt: new Date(now.getTime() - PENDING_TTL_MS) } },
    select: { id: true, environment: true, pendingRefreshTokenCiphertext: true },
    take: 100,
  });
  for (const row of rows) {
    await revokeCiphertext(row.pendingRefreshTokenCiphertext, row.environment);
    await prisma.quickBooksConnection.update({ where: { id: row.id }, data: PENDING_CLEARED });
  }
  return rows.length;
}
