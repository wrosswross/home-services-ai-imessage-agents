/**
 * Structured series for assistant chat charts. Queries public.* tables the
 * Village analytics dashboard already uses (invoices, job_expenses,
 * storefront_page_view_daily).
 */

import { Prisma } from "@prisma/client";

import { inclusiveDateBounds } from "@/lib/provider/chart-windows";
import { prisma } from "@/lib/prisma";
import type { ToolChartUi } from "@/lib/tools/shared/tool-ui-output";
import { buildChartToolUi } from "@/lib/tools/shared/tool-ui-output";

export type ChartWindow = {
  start: Date;
  end: Date;
  label: string;
};

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Calendar-day keys covering [start, end] inclusive of both endpoints' UTC
 * dates. Windows that end at "now" (mid-day) must include today so same-day
 * invoice payments are not dropped when filling the chart series.
 *
 * For exclusive midnight bounds (e.g. month end = first of next month 00:00),
 * the final key is the bound day itself and stays empty; harmless for display.
 */
export function eachDayKeys(start: Date, end: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  const endUtc = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  while (cursor <= endUtc) {
    keys.push(dayKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

/** Cap dense windows so mobile category labels stay readable. */
function sampleDayKeys(keys: string[], max = 14): string[] {
  if (keys.length <= max) return keys;
  const step = Math.ceil(keys.length / max);
  return keys.filter((_, i) => i % step === 0 || i === keys.length - 1);
}

function shortDayLabel(isoDay: string): string {
  const d = new Date(`${isoDay}T12:00:00.000Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function fillSeries(
  allKeys: string[],
  map: Map<string, number>,
  sampledKeys: string[],
): number[] {
  // When we subsample categories for display, aggregate skipped days into the
  // kept bucket so totals still match the prose summary.
  if (sampledKeys.length === allKeys.length) {
    return sampledKeys.map((k) => map.get(k) ?? 0);
  }
  const kept = new Set(sampledKeys);
  const values = new Map<string, number>(sampledKeys.map((k) => [k, 0]));
  let bucket = sampledKeys[0]!;
  for (const key of allKeys) {
    if (kept.has(key)) bucket = key;
    values.set(bucket, (values.get(bucket) ?? 0) + (map.get(key) ?? 0));
  }
  return sampledKeys.map((k) => values.get(k) ?? 0);
}

export async function getDailyInvoiceRevenue(
  tenantId: string,
  window: ChartWindow,
): Promise<{ day: string; revenueCents: number; tipCents: number }[]> {
  const rows = await prisma.$queryRaw<
    Array<{ day: Date; revenue_cents: number; tip_cents: number }>
  >(Prisma.sql`
    SELECT
      date_trunc('day', paid_at AT TIME ZONE 'UTC')::date AS day,
      -- Refunds reduce what was collected (refunded_cents).
      COALESCE(SUM(total_cents - refunded_cents), 0)::int AS revenue_cents,
      COALESCE(SUM(tip_cents), 0)::int AS tip_cents
    FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'paid'
      AND paid_at >= ${window.start.toISOString()}::timestamptz
      AND paid_at < ${window.end.toISOString()}::timestamptz
    GROUP BY 1
    ORDER BY 1
  `);

  return rows.map((r) => ({
    day: dayKey(new Date(r.day)),
    revenueCents: Number(r.revenue_cents),
    tipCents: Number(r.tip_cents),
  }));
}

export async function getDailyExpenses(
  tenantId: string,
  window: ChartWindow,
): Promise<{ day: string; expenseCents: number }[]> {
  const { startStr, endStr } = inclusiveDateBounds(window.start, window.end);
  const rows = await prisma.$queryRaw<Array<{ day: Date; expense_cents: number }>>(Prisma.sql`
    SELECT
      je.expense_date AS day,
      COALESCE(SUM(je.amount_cents), 0)::int AS expense_cents
    FROM public.job_expenses je
    WHERE je.provider_profile_id = ${tenantId}::uuid
      AND je.expense_date >= ${startStr}::date
      AND je.expense_date <= ${endStr}::date
    GROUP BY 1
    ORDER BY 1
  `);

  return rows.map((r) => ({
    day: dayKey(new Date(r.day)),
    expenseCents: Number(r.expense_cents),
  }));
}

export type RevenueByCustomerResult = {
  rows: { customerName: string; totalCents: number }[];
  grandTotalCents: number;
  truncatedCount: number;
};

export async function getRevenueByCustomer(
  tenantId: string,
  window: ChartWindow,
  limit = 8,
): Promise<RevenueByCustomerResult> {
  const rows = await prisma.$queryRaw<
    Array<{ customer_name: string | null; total_cents: number }>
  >(Prisma.sql`
    SELECT
      COALESCE(NULLIF(TRIM(i.customer_name), ''), 'Unknown') AS customer_name,
      COALESCE(SUM(i.total_cents + COALESCE(i.tip_cents, 0) - i.refunded_cents), 0)::int AS total_cents
    FROM public.invoices i
    WHERE i.provider_profile_id = ${tenantId}::uuid
      AND i.status = 'paid'
      AND i.paid_at >= ${window.start.toISOString()}::timestamptz
      AND i.paid_at < ${window.end.toISOString()}::timestamptz
    GROUP BY 1
    ORDER BY total_cents DESC
  `);

  const mapped = rows.map((r) => ({
    customerName: r.customer_name ?? "Unknown",
    totalCents: Number(r.total_cents),
  }));
  const grandTotalCents = mapped.reduce((s, r) => s + r.totalCents, 0);
  const top = mapped.slice(0, limit);
  const rest = mapped.slice(limit);
  const truncatedCount = rest.length;
  if (truncatedCount > 0) {
    top.push({
      customerName: `Other (${truncatedCount})`,
      totalCents: rest.reduce((s, r) => s + r.totalCents, 0),
    });
  }
  return { rows: top, grandTotalCents, truncatedCount };
}

export async function getStorefrontPageViewsDaily(
  tenantId: string,
  window: ChartWindow,
): Promise<{ day: string; views: number }[]> {
  const { startStr, endStr } = inclusiveDateBounds(window.start, window.end);
  try {
    const rows = await prisma.$queryRaw<Array<{ day: Date; views: number }>>(Prisma.sql`
      SELECT day, views::int AS views
      FROM public.storefront_page_view_daily
      WHERE provider_profile_id = ${tenantId}::uuid
        AND day >= ${startStr}::date
        AND day <= ${endStr}::date
      ORDER BY day ASC
    `);
    return rows.map((r) => ({
      day: dayKey(new Date(r.day)),
      views: Number(r.views),
    }));
  } catch {
    return [];
  }
}

export type CrewCostByMemberResult = {
  rows: { label: string; totalCents: number }[];
  grandTotalCents: number;
  truncatedCount: number;
};

/** Accrued crew *expense* costs (job_expenses), not payroll settlement. */
export async function getCrewPayoutsByMember(
  tenantId: string,
  window: ChartWindow,
  limit = 8,
): Promise<CrewCostByMemberResult> {
  const { startStr, endStr } = inclusiveDateBounds(window.start, window.end);
  const rows = await prisma.$queryRaw<
    Array<{ label: string | null; total_cents: number }>
  >(Prisma.sql`
    SELECT
      COALESCE(NULLIF(TRIM(je.name), ''), 'Crew cost') AS label,
      COALESCE(SUM(je.amount_cents), 0)::int AS total_cents
    FROM public.job_expenses je
    WHERE je.provider_profile_id = ${tenantId}::uuid
      AND je.category = 'crew'::"ExpenseCategory"
      AND je.expense_date >= ${startStr}::date
      AND je.expense_date <= ${endStr}::date
    GROUP BY 1
    ORDER BY total_cents DESC
  `);

  const mapped = rows.map((r) => ({
    label: r.label ?? "Crew cost",
    totalCents: Number(r.total_cents),
  }));
  const grandTotalCents = mapped.reduce((s, r) => s + r.totalCents, 0);
  const top = mapped.slice(0, limit);
  const rest = mapped.slice(limit);
  const truncatedCount = rest.length;
  if (truncatedCount > 0) {
    const otherCents = rest.reduce((s, r) => s + r.totalCents, 0);
    top.push({ label: `Other (${truncatedCount})`, totalCents: otherCents });
  }
  return { rows: top, grandTotalCents, truncatedCount };
}

export async function getCrewPayoutsByDay(
  tenantId: string,
  window: ChartWindow,
): Promise<{ day: string; totalCents: number }[]> {
  const { startStr, endStr } = inclusiveDateBounds(window.start, window.end);
  const rows = await prisma.$queryRaw<Array<{ day: Date; total_cents: number }>>(Prisma.sql`
    SELECT
      je.expense_date AS day,
      COALESCE(SUM(je.amount_cents), 0)::int AS total_cents
    FROM public.job_expenses je
    WHERE je.provider_profile_id = ${tenantId}::uuid
      AND je.category = 'crew'::"ExpenseCategory"
      AND je.expense_date >= ${startStr}::date
      AND je.expense_date <= ${endStr}::date
    GROUP BY 1
    ORDER BY 1
  `);

  return rows.map((r) => ({
    day: dayKey(new Date(r.day)),
    totalCents: Number(r.total_cents),
  }));
}

export function buildDailyRevenueChart(
  window: ChartWindow,
  daily: { day: string; revenueCents: number; tipCents: number }[],
): ToolChartUi | null {
  const allKeys = eachDayKeys(window.start, window.end);
  const sampled = sampleDayKeys(allKeys);
  const tipMap = new Map(daily.map((d) => [d.day, d.tipCents]));
  const revenueOnly = new Map(daily.map((d) => [d.day, d.revenueCents]));
  const hasTips = daily.some((d) => d.tipCents > 0);
  const categories = sampled.map(shortDayLabel);

  if (hasTips) {
    return buildChartToolUi({
      chartType: "stacked_column",
      title: `Revenue · ${window.label}`,
      subtitle: "Invoice collections + tips",
      unit: "cents",
      categories,
      series: [
        {
          key: "revenue",
          label: "Revenue",
          colorToken: "--analytics-series-3",
          values: fillSeries(allKeys, revenueOnly, sampled),
        },
        {
          key: "tips",
          label: "Tips",
          colorToken: "--analytics-series-4",
          values: fillSeries(allKeys, tipMap, sampled),
        },
      ],
    });
  }

  return buildChartToolUi({
    chartType: "column",
    title: `Revenue · ${window.label}`,
    unit: "cents",
    categories,
    series: [
      {
        key: "revenue",
        label: "Revenue",
        colorToken: "--analytics-series-3",
        values: fillSeries(allKeys, revenueOnly, sampled),
      },
    ],
  });
}

export function buildStackedProfitChart(
  window: ChartWindow,
  revenue: { day: string; revenueCents: number; tipCents: number }[],
  expenses: { day: string; expenseCents: number }[],
): ToolChartUi | null {
  const allKeys = eachDayKeys(window.start, window.end);
  const sampled = sampleDayKeys(allKeys);
  const revMap = new Map(revenue.map((d) => [d.day, d.revenueCents]));
  const tipMap = new Map(revenue.map((d) => [d.day, d.tipCents]));
  const expMap = new Map(expenses.map((d) => [d.day, d.expenseCents]));

  return buildChartToolUi({
    chartType: "stacked_column",
    title: `Revenue, tips & expenses · ${window.label}`,
    subtitle: "Stacked collections vs costs",
    unit: "cents",
    categories: sampled.map(shortDayLabel),
    series: [
      {
        key: "revenue",
        label: "Revenue",
        colorToken: "--analytics-series-3",
        values: fillSeries(allKeys, revMap, sampled),
      },
      {
        key: "tips",
        label: "Tips",
        colorToken: "--analytics-series-4",
        values: fillSeries(allKeys, tipMap, sampled),
      },
      {
        key: "expenses",
        label: "Expenses",
        colorToken: "--analytics-expense-2",
        values: fillSeries(allKeys, expMap, sampled),
      },
    ],
  });
}

export function buildCategoryPieChart(
  title: string,
  rows: { label: string; totalCents: number }[],
): ToolChartUi | null {
  if (rows.length === 0) return null;
  const top = rows.slice(0, 6);
  const rest = rows.slice(6).reduce((sum, r) => sum + r.totalCents, 0);
  const categories = top.map((r) => r.label);
  const values = top.map((r) => r.totalCents);
  if (rest > 0) {
    categories.push("Other");
    values.push(rest);
  }
  return buildChartToolUi({
    chartType: "pie",
    title,
    unit: "cents",
    categories,
    series: [
      {
        key: "amount",
        label: "Amount",
        values,
      },
    ],
  });
}

export function buildColumnFromLabeled(
  title: string,
  rows: { label: string; totalCents: number }[],
  unit: "cents" | "count" = "cents",
): ToolChartUi | null {
  if (rows.length === 0) return null;
  return buildChartToolUi({
    chartType: "column",
    title,
    unit,
    categories: rows.map((r) => r.label),
    series: [
      {
        key: "value",
        label: title,
        colorToken: "--analytics-series-3",
        values: rows.map((r) => r.totalCents),
      },
    ],
  });
}

export function buildPageViewsChart(
  window: ChartWindow,
  daily: { day: string; views: number }[],
): ToolChartUi | null {
  const allKeys = eachDayKeys(window.start, window.end);
  const sampled = sampleDayKeys(allKeys);
  const map = new Map(daily.map((d) => [d.day, d.views]));
  return buildChartToolUi({
    chartType: "column",
    title: `Page views · ${window.label}`,
    unit: "count",
    categories: sampled.map(shortDayLabel),
    series: [
      {
        key: "views",
        label: "Views",
        colorToken: "--analytics-series-2",
        values: fillSeries(allKeys, map, sampled),
      },
    ],
  });
}
