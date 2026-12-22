import "server-only";

import { prisma } from "@/records/lib/prisma";
import { fetchQboCompanyInfo, fetchQboCompanyNameWithToken } from "@/records/lib/quickbooks/api";
import { readQboAppConfig, type QboAppConfig, type QboEnvironment } from "@/records/lib/quickbooks/config";
import { intuitTidOf } from "@/records/lib/quickbooks/intuit-tid";
import {
  QboTokenRequestError,
  revokeToken,
  revokeTokenWithOutcome,
  type QboRevokeOutcome,
  type QboTokenSet,
} from "@/records/lib/quickbooks/oauth";
import { dateKeyToDate, dateToDateKey, defaultSyncFrom } from "@/records/lib/quickbooks/picks";
import { decryptQboToken } from "@/records/lib/quickbooks/token-crypto";
import { getQboAccess, QboNeedsReconnectError, tokenColumns } from "@/records/lib/quickbooks/tokens";
import { COMPANY_SCOPED_RESET } from "@/records/lib/quickbooks/company-reset";
import {
  hasCompanyWork,
  holdDifferentCompany,
  isPendingFresh,
  PENDING_CLEARED,
} from "@/records/lib/quickbooks/different-company";
import { countCustomersToCheck } from "@/records/lib/quickbooks/customers-to-check";
import type { QuickBooksState, QuickBooksView } from "@/records/lib/quickbooks/view-types";

/**
 * A business's QuickBooks connection: what the QuickBooks screen shows, the
 * save after Intuit's callback, Start sending, and disconnect.
 */

const VIEW_SELECT = {
  status: true,
  companyName: true,
  syncFrom: true,
  syncStartedAt: true,
  depositAccountId: true,
  depositAccountName: true,
  incomeAccountId: true,
  incomeAccountName: true,
  connectedAt: true,
  disconnectedAt: true,
  updatedAt: true,
  id: true,
  realmId: true,
  pendingCompanyName: true,
  pendingAt: true,
} as const;

/** The QuickBooks screen's state for a business. */
export async function getQuickBooksView(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<QuickBooksView> {
  const row = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId },
    select: VIEW_SELECT,
  });
  if (!row) {
    return {
      state: "not_connected",
      companyName: null,
      syncFrom: null,
      depositAccount: null,
      incomeAccount: null,
      connectedAt: null,
      stoppedAt: null,
      pendingCompanyName: null,
      customersToCheck: 0,
    };
  }
  const pending = isPendingFresh(row.pendingAt, now);
  const state: QuickBooksState = pending
    ? "different_company"
    : row.status !== "active"
      ? "reconnect"
      : row.syncStartedAt
        ? "connected"
        : "confirm";
  return {
    state,
    pendingCompanyName: pending ? row.pendingCompanyName : null,
    customersToCheck:
      state === "connected" ? await countCustomersToCheck(row.id, row.realmId, row.connectedAt) : 0,
    companyName: row.companyName,
    syncFrom: row.syncFrom ? dateToDateKey(row.syncFrom) : null,
    depositAccount:
      row.depositAccountId && row.depositAccountName
        ? { id: row.depositAccountId, name: row.depositAccountName }
        : null,
    incomeAccount:
      row.incomeAccountId && row.incomeAccountName
        ? { id: row.incomeAccountId, name: row.incomeAccountName }
        : null,
    connectedAt: row.connectedAt.toISOString(),
    stoppedAt: row.status === "active" ? null : (row.disconnectedAt ?? row.updatedAt).toISOString(),
  };
}

export type SaveConnectionResult =
  | { ok: true; connectionId: string; companyChanged: boolean; held?: boolean }
  | { ok: false; reason: "company_taken" };

/**
 * Saves Intuit's answer. Reconnecting the same company keeps every pick and
 * every match. A different company starts fresh with the confirm screen,
 * unless Village already sent to or matched with the first one: then the new
 * grant is held and the owner answers "A different company" first. One
 * QuickBooks company can feed one Village business.
 */
export async function saveConnectionFromCallback(input: {
  providerProfileId: string;
  userId: string;
  realmId: string;
  environment: QboEnvironment;
  tokens: QboTokenSet;
  timezone: string;
  now?: Date;
}): Promise<SaveConnectionResult> {
  const now = input.now ?? new Date();
  const takenElsewhere = await prisma.quickBooksConnection.findFirst({
    where: {
      realmId: input.realmId,
      environment: input.environment,
      status: "active",
      providerProfileId: { not: input.providerProfileId },
    },
    select: { id: true },
  });
  if (takenElsewhere) return { ok: false, reason: "company_taken" };

  const existing = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId: input.providerProfileId },
    select: {
      id: true,
      realmId: true,
      environment: true,
      syncFrom: true,
      syncStartedAt: true,
    },
  });
  const sameCompany =
    existing?.realmId === input.realmId && existing.environment === input.environment;
  const common = {
    ...tokenColumns(input.tokens),
    environment: input.environment,
    realmId: input.realmId,
    status: "active" as const,
    statusReason: null,
    lastError: null,
    lastRefreshedAt: now,
    refreshLockId: null,
    refreshLockExpiresAt: null,
    connectedByUserId: input.userId,
    disconnectedAt: null,
    ...PENDING_CLEARED,
  };

  // Another company, after Village sent to or matched with this one: hold the
  // grant and ask once. The live connection is left as it is.
  if (existing && !sameCompany && (await hasCompanyWork(existing))) {
    const companyName = await fetchQboCompanyNameWithToken({
      environment: input.environment,
      realmId: input.realmId,
      accessToken: input.tokens.accessToken,
    });
    await holdDifferentCompany({
      connectionId: existing.id,
      realmId: input.realmId,
      companyName,
      tokens: input.tokens,
      now,
    });
    return { ok: true, connectionId: existing.id, companyChanged: false, held: true };
  }

  let connectionId: string;
  if (!existing) {
    const created = await prisma.quickBooksConnection.create({
      data: {
        ...common,
        providerProfileId: input.providerProfileId,
        connectedAt: now,
        syncFrom: dateKeyToDate(defaultSyncFrom(now, input.timezone)),
      },
      select: { id: true },
    });
    connectionId = created.id;
  } else if (sameCompany) {
    await prisma.quickBooksConnection.update({
      where: { id: existing.id },
      data: {
        ...common,
        syncFrom: existing.syncFrom ?? dateKeyToDate(defaultSyncFrom(now, input.timezone)),
      },
    });
    connectionId = existing.id;
  } else {
    await prisma.quickBooksConnection.update({
      where: { id: existing.id },
      data: {
        ...common,
        ...COMPANY_SCOPED_RESET,
        companyName: null,
        connectedAt: now,
        syncFrom: dateKeyToDate(defaultSyncFrom(now, input.timezone)),
      },
    });
    connectionId = existing.id;
  }

  // The name is for the screen; the country decides the tax code on invoice
  // lines (the invoice pass reads it itself if this read fails). A failed
  // read leaves the old values.
  try {
    const info = await fetchQboCompanyInfo(connectionId, input.realmId);
    // No Country set in QuickBooks is kept as "" (read, none given), so the
    // invoice pass doesn't read it again every hour.
    await prisma.quickBooksConnection.update({
      where: { id: connectionId },
      data: {
        ...(info.name ? { companyName: info.name } : {}),
        companyCountry: info.country ?? "",
      },
    });
  } catch (err) {
    console.error("[quickbooks] company name read failed", {
      err: err instanceof Error ? err.message : "unknown",
    });
  }
  return { ok: true, connectionId, companyChanged: Boolean(existing) && !sameCompany };
}

const DISCONNECTED = {
  status: "disconnected" as const,
  accessTokenCiphertext: null,
  refreshTokenCiphertext: null,
  accessTokenExpiresAt: null,
  refreshLockId: null,
  refreshLockExpiresAt: null,
};

export type DisconnectResult = { ok: true } | { ok: false; reason: "revoke_failed" };

/**
 * The app keys and plain refresh token to revoke, or null when there is
 * nothing Village can revoke: no token, one that won't decrypt, no app keys,
 * or a grant made in the other Intuit environment. A stored environment that
 * differs from QBO_ENVIRONMENT is skipped on purpose: this app's keys belong
 * to the other environment and Intuit would refuse them, so nothing is sent.
 */
function revocableToken(
  ciphertext: string | null,
  environment: QboEnvironment,
): { app: QboAppConfig; token: string } | null {
  if (!ciphertext) return null;
  const app = readQboAppConfig();
  if (!app || app.environment !== environment) return null;
  try {
    return { app, token: decryptQboToken(ciphertext) };
  } catch {
    return null;
  }
}

/**
 * The owner's Disconnect: revoke the grant at Intuit, then forget the
 * tokens. The company and picks stay, so reconnecting the same company
 * carries on. If Intuit can't be reached the connection stays as it is, so
 * nothing is left granted at Intuit that Village can no longer revoke.
 */
export async function disconnectQuickBooks(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<DisconnectResult> {
  const row = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId },
    select: {
      id: true,
      refreshTokenCiphertext: true,
      pendingRefreshTokenCiphertext: true,
      environment: true,
    },
  });
  if (!row) return { ok: true };
  // A held "different company" grant goes back too, so Disconnect leaves no
  // grant at Intuit for the hourly sweep to find later.
  for (const ciphertext of [row.refreshTokenCiphertext, row.pendingRefreshTokenCiphertext]) {
    const revocable = revocableToken(ciphertext, row.environment);
    if (revocable && !(await revokeToken(revocable.app, revocable.token))) {
      return { ok: false, reason: "revoke_failed" };
    }
  }
  await prisma.quickBooksConnection.update({
    where: { id: row.id },
    data: {
      ...DISCONNECTED,
      ...PENDING_CLEARED,
      statusReason: "disconnected_in_village",
      disconnectedAt: now,
    },
  });
  return { ok: true };
}

/**
 * Account deletion: give the grant back to Intuit before the rows go.
 * Deleting the row forgets the tokens but leaves the grant live at Intuit,
 * where nobody could revoke it any more. A held "different company" grant is
 * given back too, since the hourly sweep can't find it once the row is gone.
 * Same revoke call and the same skip rule as Disconnect (revocableToken: a
 * grant from the other environment is never sent). Throws when Intuit didn't
 * confirm, carrying intuit_tid; deletion logs that and carries on.
 */
export async function revokeQuickBooksForDeletedAccount(providerProfileId: string): Promise<void> {
  const row = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId },
    select: {
      refreshTokenCiphertext: true,
      pendingRefreshTokenCiphertext: true,
      environment: true,
    },
  });
  if (!row) return;
  let failed: QboRevokeOutcome | null = null;
  for (const ciphertext of [row.refreshTokenCiphertext, row.pendingRefreshTokenCiphertext]) {
    if (!ciphertext) continue;
    // A grant from the other Intuit environment can't be revoked with these
    // keys (see revocableToken). Anything else stored but unrevocable (no app
    // keys, a token that won't decrypt) is a live grant nobody can give back,
    // so it is reported rather than dropped without a trace.
    const app = readQboAppConfig();
    if (app && app.environment !== row.environment) continue;
    const revocable = revocableToken(ciphertext, row.environment);
    if (!revocable) {
      failed ??= { ok: false, status: null, intuitTid: null };
      continue;
    }
    const outcome = await revokeTokenWithOutcome(revocable.app, revocable.token);
    if (!outcome.ok) failed ??= outcome;
  }
  if (failed) {
    throw new QboTokenRequestError(
      `QuickBooks revoke failed (${failed.status ?? "no answer"})`,
      failed.status,
      failed.intuitTid,
    );
  }
}

/**
 * Intuit's Disconnect URL: Intuit sends the owner here after they disconnect
 * Village inside QuickBooks, with the company's realmId. The request isn't
 * signed, so it never disconnects anything on its word: each matching
 * connection is checked by asking Intuit for a fresh token, and only a
 * refused grant marks it disconnected.
 */
export async function confirmIntuitDisconnect(input: {
  realmId: string | null;
  providerProfileId: string | null;
  now?: Date;
}): Promise<number> {
  const where = input.realmId
    ? { realmId: input.realmId, status: "active" as const }
    : input.providerProfileId
      ? { providerProfileId: input.providerProfileId, status: "active" as const }
      : null;
  if (!where) return 0;
  const rows = await prisma.quickBooksConnection.findMany({
    where,
    select: { id: true, lastRefreshedAt: true },
    take: 5,
  });
  const nowMs = (input.now ?? new Date()).getTime();
  let gone = 0;
  for (const row of rows) {
    // An unsigned GET can be replayed: ask Intuit at most once a minute per connection.
    if (row.lastRefreshedAt && nowMs - row.lastRefreshedAt.getTime() < 60_000) continue;
    try {
      await getQboAccess(row.id, { force: true });
    } catch (err) {
      if (!(err instanceof QboNeedsReconnectError)) {
        // Intuit didn't answer clearly: leave the connection, but keep the
        // trace id so the call can be found with Intuit support.
        console.error("[quickbooks] disconnect check failed", {
          connectionId: row.id,
          err: err instanceof Error ? err.message : "unknown",
          intuitTid: intuitTidOf(err),
        });
        continue;
      }
      await prisma.quickBooksConnection.updateMany({
        where: { id: row.id, status: { not: "disconnected" } },
        data: {
          ...DISCONNECTED,
          statusReason: "disconnected_in_quickbooks",
          disconnectedAt: input.now ?? new Date(),
        },
      });
      gone += 1;
    }
  }
  return gone;
}

export type StartSendingInput = {
  syncFrom: string;
  depositAccount: { id: string; name: string };
  incomeAccount: { id: string; name: string };
};

/**
 * Start sending: keeps the confirmed picks and marks the connection as
 * sending. Customers and items go from here;
 * invoices, payments and deposits follow in later slices, from `syncFrom`.
 */
export async function startSending(
  providerProfileId: string,
  input: StartSendingInput,
  now: Date = new Date(),
): Promise<boolean> {
  const updated = await prisma.quickBooksConnection.updateMany({
    where: { providerProfileId, status: "active" },
    data: {
      syncFrom: dateKeyToDate(input.syncFrom),
      depositAccountId: input.depositAccount.id,
      depositAccountName: input.depositAccount.name.slice(0, 200),
      incomeAccountId: input.incomeAccount.id,
      incomeAccountName: input.incomeAccount.name.slice(0, 200),
      syncStartedAt: now,
    },
  });
  return updated.count === 1;
}
