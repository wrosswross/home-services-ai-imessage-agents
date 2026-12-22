import { graphRequest, META_RATE_LIMIT_CODES, MetaGraphError } from "@/records/lib/meta/connect/graph";

/**
 * Ads Insights reads for ad spend. One call per ad account
 * per fetch: level=campaign, time_increment=1 (a row per day) and the
 * publisher_platform breakdown, so a campaign that runs on both apps splits
 * between the Facebook ad and Instagram ad sources instead of counting twice.
 * Every call takes an injected `fetch` so tests stay offline.
 *
 * Docs read Nov 29, 2026 (Graph v27.0):
 * - GET /act_{ad-account-id}/insights: level {ad, adset, campaign, account};
 *   time_increment 1 is daily; time_range {since, until}, both whole days;
 *   fields spend ("estimated total amount"), account_currency, campaign_id,
 *   campaign_name, date_start, date_stop.
 *   https://developers.facebook.com/docs/marketing-api/reference/ad-account/insights/
 * - "We report ad insights data in the ad account's timezone." Throttling is
 *   error code 4 (subcode 1504022 when global); back off and query again.
 *   https://developers.facebook.com/docs/marketing-api/insights/best-practices/
 * - Ads Insights business use case limit: error code 80000.
 *   https://developers.facebook.com/docs/graph-api/overview/rate-limiting/
 * - publisher_platform: "Which platform your ad was shown, for example on
 *   Facebook, Instagram, or Audience Network."
 *   https://developers.facebook.com/docs/marketing-api/insights/breakdowns/
 * - Too much data in one call is error 100, subcode 1487534: "narrow the date
 *   range" or split the query. Insights "do not change after 28 days of being
 *   reported" (best practices page, read Nov 29, 2026).
 */

export type CampaignSpendRow = {
  campaignId: string;
  campaignName: string | null;
  /** YYYY-MM-DD, the ad account's day. */
  day: string;
  /** Meta's publisher_platform, lowercased. */
  platform: string;
  /** Hundredths of the account currency (cents for USD). */
  spendCents: number;
  currency: string;
};

/** Meta's throttling, including the Ads Insights limit (80000). Retry later; never a reason to stop. */
export class MetaSpendThrottledError extends Error {
  constructor(readonly code: number | null) {
    super(`meta insights throttled${code !== null ? ` code ${code}` : ""}`);
    this.name = "MetaSpendThrottledError";
  }
}

/** Meta wouldn't return one day of one account's spend (too much data, 100/1487534). */
export class MetaSpendTooMuchDataError extends Error {
  constructor(readonly day: string) {
    super(`meta insights too much data for ${day}`);
    this.name = "MetaSpendTooMuchDataError";
  }
}

const INSIGHTS_THROTTLE_CODES = new Set([...META_RATE_LIMIT_CODES, 80000]);
/** Enough for 28 days of a busy account at 500 rows a page; beyond it, the rest waits a day. */
const MAX_PAGES = 20;
const PAGE_SIZE = "500";

const str = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

/**
 * "12.345" -> 1235. Meta sends spend as a decimal string in the account's
 * currency; parsed digit by digit so float error never moves a cent. Null for
 * anything that isn't a plain non-negative decimal.
 */
export function spendToHundredths(raw: unknown): number | null {
  const text = str(raw);
  if (!text || !/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const padded = `${fraction}000`;
  let cents = Number(whole) * 100 + Number(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** "act_123" whether Meta's list gave "act_123" or "123". */
export function adAccountNode(id: string): string {
  const trimmed = id.trim();
  return trimmed.startsWith("act_") ? trimmed : `act_${trimmed}`;
}

export function isThrottle(err: unknown): boolean {
  if (!(err instanceof MetaGraphError)) return false;
  if (err.info.status === 429) return true;
  return err.info.code !== null && INSIGHTS_THROTTLE_CODES.has(err.info.code);
}

/** Meta's "too much data for one call" (100, subcode 1487534): ask for fewer days. */
export function isTooMuchData(err: unknown): boolean {
  return err instanceof MetaGraphError && err.info.code === 100 && err.info.subcode === 1487534;
}

/** Invalid or expired user token (code 190): only a reconnect brings spend back. */
export function isTokenInvalid(err: unknown): boolean {
  return err instanceof MetaGraphError && err.info.code === 190;
}

/**
 * Daily spend per campaign and platform for one ad account, `since` to
 * `until` inclusive (the account's days). Days with no spend aren't returned.
 * Throws MetaSpendThrottledError when Meta throttles, so the caller's retry
 * waits; any other MetaGraphError is thrown as is.
 */
export async function fetchCampaignSpend(
  args: { adAccountId: string; userToken: string; since: string; until: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CampaignSpendRow[]> {
  const rows: CampaignSpendRow[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params: Record<string, string> = {
      level: "campaign",
      time_increment: "1",
      breakdowns: "publisher_platform",
      fields: "campaign_id,campaign_name,spend,account_currency,date_start",
      time_range: JSON.stringify({ since: args.since, until: args.until }),
      limit: PAGE_SIZE,
      access_token: args.userToken,
    };
    if (after) params.after = after;
    let data: Record<string, unknown>;
    try {
      data = await graphRequest(
        "GET",
        `${encodeURIComponent(adAccountNode(args.adAccountId))}/insights`,
        params,
        fetchImpl,
      );
    } catch (err) {
      if (isThrottle(err)) {
        throw new MetaSpendThrottledError(err instanceof MetaGraphError ? err.info.code : null);
      }
      throw err;
    }
    for (const raw of Array.isArray(data.data) ? data.data : []) {
      const row = (raw ?? {}) as Record<string, unknown>;
      const campaignId = str(row.campaign_id);
      const day = str(row.date_start);
      const spendCents = spendToHundredths(row.spend);
      const currency = str(row.account_currency)?.toUpperCase() ?? null;
      if (!campaignId || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      if (spendCents === null || !currency || !/^[A-Z]{3}$/.test(currency)) continue;
      rows.push({
        campaignId: campaignId.slice(0, 64),
        campaignName: str(row.campaign_name)?.slice(0, 200) ?? null,
        day,
        platform: (str(row.publisher_platform) ?? "unknown").toLowerCase().slice(0, 32),
        spendCents,
        currency,
      });
    }
    const paging = data.paging as { cursors?: { after?: unknown }; next?: unknown } | undefined;
    after = paging?.next ? str(paging.cursors?.after) : null;
    if (!after) break;
  }
  return rows;
}

const dayMs = (key: string): number => Date.parse(`${key}T00:00:00.000Z`);
const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * fetchCampaignSpend, splitting the window in half whenever Meta says it's
 * too much data for one call, down to single days. One call when the window
 * fits (the usual case). Throws MetaSpendTooMuchDataError when even one day
 * is too much, so the caller says spend can't load instead of guessing.
 */
export async function fetchCampaignSpendSplitting(
  args: { adAccountId: string; userToken: string; since: string; until: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CampaignSpendRow[]> {
  try {
    return await fetchCampaignSpend(args, fetchImpl);
  } catch (err) {
    if (!isTooMuchData(err)) throw err;
    if (args.since >= args.until) throw new MetaSpendTooMuchDataError(args.since);
    const days = Math.round((dayMs(args.until) - dayMs(args.since)) / 86_400_000) + 1;
    const firstUntil = dayKey(dayMs(args.since) + (Math.ceil(days / 2) - 1) * 86_400_000);
    const secondSince = dayKey(dayMs(firstUntil) + 86_400_000);
    const first = await fetchCampaignSpendSplitting({ ...args, until: firstUntil }, fetchImpl);
    const second = await fetchCampaignSpendSplitting({ ...args, since: secondSince }, fetchImpl);
    return [...first, ...second];
  }
}
