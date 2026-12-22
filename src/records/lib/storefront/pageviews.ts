import { prisma } from "@/records/lib/prisma";
import { utmDimensionOrEmpty } from "./campaign-link";

/** Midnight UTC for the calendar day of `d`. */
export function utcDayDate(d: Date = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

type PageViewDelegate = {
  upsert: (args: unknown) => Promise<unknown>;
  findMany: (args: unknown) => Promise<Array<{ day: Date; views: number }>>;
  aggregate: (args: unknown) => Promise<{ _sum: { views: number | null } }>;
};

type PageViewBySourceDelegate = {
  upsert: (args: unknown) => Promise<unknown>;
  findMany: (args: unknown) => Promise<
    Array<{
      utmSource: string;
      utmMedium: string;
      utmCampaign: string;
      views: number;
    }>
  >;
};

/**
 * Prisma client is cached on `globalThis` in dev. After adding a model, a
 * long-lived `npm run dev` process can still hold a pre-generate client where
 * the new delegate is missing; treat that as "no data" so Analytics doesn't
 * 500 until the server is restarted.
 */
function pageViewDaily(): PageViewDelegate | null {
  const delegate = (prisma as unknown as { storefrontPageViewDaily?: PageViewDelegate })
    .storefrontPageViewDaily;
  return delegate ?? null;
}

function pageViewBySourceDaily(): PageViewBySourceDelegate | null {
  const delegate = (
    prisma as unknown as { storefrontPageViewBySourceDaily?: PageViewBySourceDelegate }
  ).storefrontPageViewBySourceDaily;
  return delegate ?? null;
}

function emptySeries(start: Date, end: Date): PageViewDayPoint[] {
  const rangeStart = utcDayDate(start);
  const rangeEnd = utcDayDate(end);
  const points: PageViewDayPoint[] = [];
  const cursor = new Date(rangeStart);
  let guard = 0;
  while (cursor <= rangeEnd && guard < 400) {
    points.push({ date: dayKey(cursor), views: 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return points;
}

export type PageViewAttribution = {
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  formId?: string | null;
};

const FORM_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hostedFormId(value: string | null | undefined): string | null {
  return value && FORM_ID_RE.test(value) ? value : null;
}

/**
 * Increment today's pageview counters for a public storefront (total + by UTM).
 * Hosted Capture loads may pass formId. That grain is stored on the existing
 * by-source unique key (campaign falls back to the form id) so we do not add
 * a table.
 */
export async function recordStorefrontPageView(
  providerProfileId: string,
  at: Date = new Date(),
  attribution: PageViewAttribution = {},
): Promise<void> {
  const day = utcDayDate(at);
  const total = pageViewDaily();
  if (total) {
    await total.upsert({
      where: {
        providerProfileId_day: { providerProfileId, day },
      },
      create: { providerProfileId, day, views: 1 },
      update: { views: { increment: 1 } },
    });
  }

  const bySource = pageViewBySourceDaily();
  if (!bySource) return;

  const formId = hostedFormId(attribution.formId);
  const utmSource = utmDimensionOrEmpty(attribution.utmSource);
  const hasMarketingSource = Boolean(utmSource);
  const utmMedium =
    utmDimensionOrEmpty(attribution.utmMedium) ||
    (formId && !hasMarketingSource ? "hosted_form" : "");
  const utmCampaign =
    utmDimensionOrEmpty(attribution.utmCampaign) ||
    (formId && !hasMarketingSource ? formId : "");

  await bySource.upsert({
    where: {
      providerProfileId_day_utmSource_utmMedium_utmCampaign: {
        providerProfileId,
        day,
        utmSource,
        utmMedium,
        utmCampaign,
      },
    },
    create: {
      providerProfileId,
      day,
      utmSource,
      utmMedium,
      utmCampaign,
      views: 1,
    },
    update: { views: { increment: 1 } },
  });
}

export type PageViewDayPoint = { date: string; views: number };

export type PageViewBySourceRow = {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  views: number;
  formId: string | null;
};

/**
 * Contiguous per-day pageview series from `start` through `end` (UTC days).
 * Missing days are filled with 0 so sparklines line up with other KPIs.
 */
export async function getStorefrontPageViewSeries(opts: {
  providerProfileId: string;
  start: Date;
  end: Date;
}): Promise<PageViewDayPoint[]> {
  const table = pageViewDaily();
  if (!table) return emptySeries(opts.start, opts.end);

  const rangeStart = utcDayDate(opts.start);
  const rangeEnd = utcDayDate(opts.end);

  try {
    const rows = await table.findMany({
      where: {
        providerProfileId: opts.providerProfileId,
        day: { gte: rangeStart, lte: rangeEnd },
      },
      select: { day: true, views: true },
    });
    const byDay = new Map(rows.map((r) => [dayKey(r.day), r.views]));

    const points: PageViewDayPoint[] = [];
    const cursor = new Date(rangeStart);
    let guard = 0;
    while (cursor <= rangeEnd && guard < 400) {
      const k = dayKey(cursor);
      points.push({ date: k, views: byDay.get(k) ?? 0 });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      guard += 1;
    }
    return points;
  } catch (err) {
    // Table not migrated yet, or transient DB error; don't take down Analytics.
    console.error("[pageviews] getStorefrontPageViewSeries failed:", err);
    return emptySeries(opts.start, opts.end);
  }
}

export async function sumStorefrontPageViews(opts: {
  providerProfileId: string;
  start: Date;
  end: Date;
  /** When true, `end` is exclusive (matches prior-period windows). */
  endExclusive?: boolean;
}): Promise<number> {
  const table = pageViewDaily();
  if (!table) return 0;

  const dayFilter = opts.endExclusive
    ? { gte: utcDayDate(opts.start), lt: utcDayDate(opts.end) }
    : { gte: utcDayDate(opts.start), lte: utcDayDate(opts.end) };

  try {
    const agg = await table.aggregate({
      where: {
        providerProfileId: opts.providerProfileId,
        day: dayFilter,
      },
      _sum: { views: true },
    });
    return agg._sum.views ?? 0;
  } catch (err) {
    console.error("[pageviews] sumStorefrontPageViews failed:", err);
    return 0;
  }
}

/** Summed visits in range, grouped by UTM dimensions (for Sources funnel). */
export async function getStorefrontPageViewsBySource(opts: {
  providerProfileId: string;
  start: Date;
  end: Date;
}): Promise<PageViewBySourceRow[]> {
  const table = pageViewBySourceDaily();
  if (!table) return [];

  try {
    const rows = await table.findMany({
      where: {
        providerProfileId: opts.providerProfileId,
        day: { gte: utcDayDate(opts.start), lte: utcDayDate(opts.end) },
      },
      select: {
        utmSource: true,
        utmMedium: true,
        utmCampaign: true,
        views: true,
      },
    });

    const map = new Map<string, PageViewBySourceRow>();
    for (const row of rows) {
      const key = `${row.utmSource}\0${row.utmMedium}\0${row.utmCampaign}`;
      const existing = map.get(key);
      if (existing) {
        existing.views += row.views;
      } else {
        map.set(key, {
          utmSource: row.utmSource || null,
          utmMedium: row.utmMedium || null,
          utmCampaign: row.utmCampaign || null,
          views: row.views,
          formId: hostedFormId(row.utmCampaign),
        });
      }
    }
    return Array.from(map.values());
  } catch (err) {
    console.error("[pageviews] getStorefrontPageViewsBySource failed:", err);
    return [];
  }
}
