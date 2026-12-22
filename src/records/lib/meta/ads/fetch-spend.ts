import "server-only";

import type { MetaSpendBlocked } from "@/records/db/client";

import { providerZone } from "@/records/lib/analytics/revenue";
import { dateKeyInTimeZone } from "@/records/lib/jobs/provider-date-key";
import { fetchAdAccounts, MetaGraphError, type MetaAdAccount } from "@/records/lib/meta/connect/graph";
import { fetchCampaignPages, type CampaignPages } from "@/records/lib/meta/ads/campaign-pages";
import {
  adAccountNode,
  fetchCampaignSpendSplitting,
  isThrottle,
  isTokenInvalid,
  MetaSpendThrottledError,
  MetaSpendTooMuchDataError,
  type CampaignSpendRow,
} from "@/records/lib/meta/ads/insights";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { prisma } from "@/records/lib/prisma";

/**
 * The daily ad spend fetch for one connection: one Ads
 * Insights call per shared ad account, written into meta_campaign_spend.
 * Spend is read from Meta, never typed in.
 *
 * - Spend counts from the connect day (Analytics starts there), so the first
 *   fetch reads from the connect day only, not a backfill.
 * - After that: the last 28 days, because Meta can still change Insights for
 *   28 days. A fetch that missed days reaches back to cover them.
 * - Days are the owner's days for the window ends (their zone); Meta reports
 *   each row in the ad account's own zone, usually the same one.
 * - Every campaign's spend in the shared accounts is kept. Which campaigns
 *   are this Page's is decided when Analytics reads it (meta_campaign_pages:
 *   the Pages each campaign's ads promote, refreshed at most daily here), so
 *   an agency's other clients never count and a campaign of ours with spend
 *   and no leads still shows.
 * - Throttling throws MetaSpendThrottledError so the Inngest retry waits.
 *   Too much data splits the window; still too much for one day says spend
 *   can't load ("unavailable") rather than "no ad account".
 */

/** Insights "do not change after 28 days of being reported" (Meta's best practices). */
export const SPEND_REFRESH_DAYS = 28;
/** After a long outage, never ask for more than this (the window splits if Meta says too much). */
export const SPEND_MAX_CATCHUP_DAYS = 90;
/** Agencies can share many accounts; more than this is never one business's spend. */
export const MAX_AD_ACCOUNTS = 5;
/**
 * Campaign-to-Page answers are reused until the next daily run (20 hours, so
 * a run a few minutes early still asks again, and never more than once a run).
 */
const CAMPAIGN_PAGES_TTL_MS = 20 * 60 * 60 * 1000;
/** At most this many campaigns asked about per run (10 multi-id calls); the rest wait a day. */
const MAX_CAMPAIGN_PAGE_LOOKUPS = 500;

export type SpendFetchResult =
  | { status: "fetched"; rows: number; accounts: number; since: string; until: string }
  | { status: "blocked"; blocked: MetaSpendBlocked }
  | { status: "skipped"; reason: "not_found" | "not_active" | "token_unreadable" };

export type SpendFetchDeps = {
  fetchImpl?: typeof fetch;
  decrypt?: (stored: string) => string;
  listAdAccounts?: (userToken: string) => Promise<MetaAdAccount[]>;
  lookupCampaignPages?: (campaignIds: string[], userToken: string) => Promise<CampaignPages[]>;
};

/** "2026-11-29" plus `days` (negative goes back), by calendar date. */
export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** The days to fetch, inclusive, in the owner's zone. Never before the connect day. */
export function spendWindow(
  now: Date,
  timezone: string | null | undefined,
  lastFetchedAt: Date | null,
  connectedAt: Date,
): { since: string; until: string } {
  const zone = providerZone(timezone);
  const until = dateKeyInTimeZone(now, zone);
  const connectedDay = dateKeyInTimeZone(connectedAt, zone);
  const cap = addDays(until, -(SPEND_MAX_CATCHUP_DAYS - 1));
  const floor = connectedDay > cap ? connectedDay : cap;
  if (!lastFetchedAt) return { since: floor < until ? floor : until, until };
  const refresh = addDays(until, -(SPEND_REFRESH_DAYS - 1));
  // After days of failed fetches, pick up from the day of the last good one (it was partial).
  const sinceLast = dateKeyInTimeZone(lastFetchedAt, zone);
  const since = sinceLast < refresh ? sinceLast : refresh;
  const bounded = since < floor ? floor : since;
  return { since: bounded < until ? bounded : until, until };
}

/**
 * With more than MAX_AD_ACCOUNTS shared, accounts known to run this Page's
 * campaigns come first, then the rest by id.
 */
export function rankAdAccounts(
  accounts: MetaAdAccount[],
  preferred: ReadonlySet<string>,
): MetaAdAccount[] {
  const isPreferred = (a: MetaAdAccount) => preferred.has(adAccountNode(a.id));
  return [...accounts]
    .sort(
      (a, b) =>
        Number(isPreferred(b)) - Number(isPreferred(a)) ||
        adAccountNode(a.id).localeCompare(adAccountNode(b.id)),
    )
    .slice(0, MAX_AD_ACCOUNTS);
}

const asDate = (key: string): Date => new Date(`${key}T00:00:00.000Z`);

async function block(connectionId: string, blocked: MetaSpendBlocked): Promise<SpendFetchResult> {
  await prisma.metaPageConnection.update({
    where: { id: connectionId },
    data: { spendBlocked: blocked },
    select: { id: true },
  });
  return { status: "blocked", blocked };
}

export async function runSpendFetch(
  connectionId: string,
  opts: { now?: Date } = {},
  deps: SpendFetchDeps = {},
): Promise<SpendFetchResult> {
  const now = opts.now ?? new Date();
  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      status: true,
      adsTokenCiphertext: true,
      pageId: true,
      createdAt: true,
      spendFetchedAt: true,
      providerProfile: { select: { timezone: true } },
    },
  });
  if (!connection) return { status: "skipped", reason: "not_found" };
  if (connection.status !== "active") return { status: "skipped", reason: "not_active" };
  if (!connection.adsTokenCiphertext) return block(connection.id, "no_ad_account");

  let userToken: string;
  try {
    userToken = (deps.decrypt ?? decryptMetaToken)(connection.adsTokenCiphertext);
  } catch {
    return { status: "skipped", reason: "token_unreadable" };
  }

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let accounts: MetaAdAccount[];
  try {
    accounts = await (deps.listAdAccounts ?? ((t: string) => fetchAdAccounts(t, fetchImpl)))(
      userToken,
    );
  } catch (err) {
    if (isTokenInvalid(err)) return block(connection.id, "reconnect");
    if (isThrottle(err)) throw new MetaSpendThrottledError(null);
    throw err;
  }
  const lookup =
    deps.lookupCampaignPages ??
    ((ids: string[], token: string) => fetchCampaignPages(ids, token, fetchImpl));
  const sharedCount = accounts.length;
  if (sharedCount === 0) return block(connection.id, "no_ad_account");
  const looked: CampaignPages[] = [];
  let preferred = new Set<string>();
  if (sharedCount > MAX_AD_ACCOUNTS) {
    const known = await accountsPromotingPage(connection, userToken, lookup, now);
    preferred = known.accounts;
    looked.push(...known.looked);
  }
  accounts = rankAdAccounts(accounts, preferred);

  const window = spendWindow(
    now,
    connection.providerProfile.timezone,
    connection.spendFetchedAt,
    connection.createdAt,
  );
  const rows: Array<CampaignSpendRow & { adAccountId: string }> = [];
  const fetched: string[] = [];
  for (const account of accounts) {
    const adAccountId = adAccountNode(account.id);
    try {
      const accountRows = await fetchCampaignSpendSplitting(
        { adAccountId, userToken, since: window.since, until: window.until },
        fetchImpl,
      );
      rows.push(...accountRows.map((row) => ({ ...row, adAccountId })));
      fetched.push(adAccountId);
    } catch (err) {
      if (err instanceof MetaSpendThrottledError) throw err;
      // Too much even one day at a time: say spend can't load; a partial total would mislead.
      if (err instanceof MetaSpendTooMuchDataError) return block(connection.id, "unavailable");
      if (isTokenInvalid(err)) return block(connection.id, "reconnect");
      // A 4xx on one account (unshared since, no ads_read on it): leave it out.
      if (err instanceof MetaGraphError && !err.retryable) continue;
      throw err;
    }
  }
  if (fetched.length === 0) return block(connection.id, "no_ad_account");

  // Which Pages each campaign promotes, asked at most once a day per campaign.
  // Best effort: a campaign Meta didn't answer for is asked again tomorrow.
  const lookedIds = new Set(looked.map((l) => l.campaignId));
  const campaignIds = [...new Set(rows.map((r) => r.campaignId))].filter(
    (id) => !lookedIds.has(id),
  );
  if (campaignIds.length > 0) {
    const cached = await prisma.metaCampaignPage.findMany({
      where: { connectionId: connection.id, campaignId: { in: campaignIds } },
      select: { campaignId: true, fetchedAt: true },
    });
    const askedAt = new Map(cached.map((c) => [c.campaignId, c.fetchedAt.getTime()]));
    // Never asked first, then the longest ago: every answer goes stale by the
    // next daily run, so a fixed order past the cap would ask about the same
    // campaigns every day and never reach the rest.
    const stale = campaignIds
      .filter((id) => {
        const at = askedAt.get(id);
        return at === undefined || now.getTime() - at >= CAMPAIGN_PAGES_TTL_MS;
      })
      .sort((a, b) => (askedAt.get(a) ?? -Infinity) - (askedAt.get(b) ?? -Infinity))
      .slice(0, MAX_CAMPAIGN_PAGE_LOOKUPS);
    if (stale.length > 0) looked.push(...(await lookup(stale, userToken)));
  }

  const range = { gte: asDate(window.since), lte: asDate(window.until) };
  const allRead = fetched.length === accounts.length;
  await prisma.$transaction([
    // Meta leaves out days with no spend, so the window is replaced whole. An
    // account that failed this time keeps its rows (only accounts read now are
    // replaced; rows from before accounts were kept go with them).
    prisma.metaCampaignSpend.deleteMany({
      where: allRead
        ? { connectionId: connection.id, day: range }
        : {
            connectionId: connection.id,
            day: range,
            OR: [{ adAccountId: { in: fetched } }, { adAccountId: null }],
          },
    }),
    prisma.metaCampaignSpend.createMany({
      data: rows.map((row) => ({
        connectionId: connection.id,
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        adAccountId: row.adAccountId,
        day: asDate(row.day),
        platform: row.platform,
        spendCents: row.spendCents,
        currency: row.currency,
        fetchedAt: now,
      })),
      skipDuplicates: true,
    }),
    prisma.metaCampaignPage.deleteMany({
      where: { connectionId: connection.id, campaignId: { in: looked.map((l) => l.campaignId) } },
    }),
    prisma.metaCampaignPage.createMany({
      data: looked.map((l) => ({
        connectionId: connection.id,
        campaignId: l.campaignId,
        adAccountId: l.adAccountId,
        pageIds: l.pageIds,
        fetchedAt: now,
      })),
      skipDuplicates: true,
    }),
    prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: {
        spendFetchedAt: now,
        spendBlocked: null,
        // Analytics reads a single shared account as "every campaign is ours"
        // until Meta names a campaign's Pages; with several, it never assumes.
        adAccountId: sharedCount === 1 ? adAccountNode(accounts[0]!.id) : null,
      },
      select: { id: true },
    }),
  ]);
  return {
    status: "fetched",
    rows: rows.length,
    accounts: fetched.length,
    since: window.since,
    until: window.until,
  };
}

/**
 * Ad accounts that run this Page's campaigns: from the cached campaign Pages,
 * plus the accounts of campaigns that brought this Page a lead (asked of
 * Meta when not cached). Used only to pick accounts past the cap.
 */
async function accountsPromotingPage(
  connection: { id: string; pageId: string },
  userToken: string,
  lookup: (ids: string[], token: string) => Promise<CampaignPages[]>,
  now: Date,
): Promise<{ accounts: Set<string>; looked: CampaignPages[] }> {
  const [cached, receipts] = await Promise.all([
    prisma.metaCampaignPage.findMany({
      where: { connectionId: connection.id },
      select: { campaignId: true, adAccountId: true, pageIds: true, fetchedAt: true },
    }),
    // This Page's receipts only (a Page switch keeps the old Page's receipts).
    prisma.metaLeadReceipt.findMany({
      where: { connectionId: connection.id, pageId: connection.pageId, campaignId: { not: null } },
      select: { campaignId: true },
      distinct: ["campaignId"],
    }),
  ]);
  const accounts = new Set<string>();
  const leadCampaigns = new Set(receipts.map((r) => r.campaignId!));
  for (const row of cached) {
    if (!row.adAccountId) continue;
    if (row.pageIds.includes(connection.pageId) || leadCampaigns.has(row.campaignId)) {
      accounts.add(row.adAccountId);
    }
  }
  const fresh = new Set(
    cached
      .filter((c) => now.getTime() - c.fetchedAt.getTime() < CAMPAIGN_PAGES_TTL_MS)
      .map((c) => c.campaignId),
  );
  const unknown = [...leadCampaigns]
    .filter((id) => !fresh.has(id))
    .slice(0, MAX_CAMPAIGN_PAGE_LOOKUPS);
  const looked = unknown.length ? await lookup(unknown, userToken) : [];
  for (const row of looked) if (row.adAccountId) accounts.add(row.adAccountId);
  return { accounts, looked };
}
