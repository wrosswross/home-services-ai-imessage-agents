/**
 * Shared time windows for provider analytics / payroll tools.
 *
 * DATE-column queries must include the calendar day that contains a mid-day
 * "now" end. Exclusive midnight bounds (e.g. first of next month) stay exclusive.
 */

export type ChartWindowName =
  | "this_week"
  | "last_week"
  | "this_month"
  | "last_month"
  | "last_30_days"
  | "this_year";

export type ChartWindow = {
  start: Date;
  end: Date;
  label: string;
};

function utcDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Inclusive YYYY-MM-DD bounds for Postgres DATE columns.
 * Through-now windows (end mid-day) include today's UTC date.
 * Exclusive midnight ends exclude the bound day itself.
 */
export function inclusiveDateBounds(
  start: Date,
  end: Date,
): { startStr: string; endStr: string } {
  const startStr = utcDayKey(start);
  const endDay = utcDayKey(end);
  const exclusiveMidnight =
    end.getUTCHours() === 0 &&
    end.getUTCMinutes() === 0 &&
    end.getUTCSeconds() === 0 &&
    end.getUTCMilliseconds() === 0;

  if (!exclusiveMidnight) {
    return { startStr, endStr: endDay };
  }

  const prev = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  prev.setUTCDate(prev.getUTCDate() - 1);
  // Empty / inverted window: fall back to start day so queries stay valid.
  if (prev.getTime() < Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())) {
    return { startStr, endStr: startStr };
  }
  return { startStr, endStr: utcDayKey(prev) };
}

export function buildChartWindow(
  window: ChartWindowName,
  now: Date = new Date(),
): ChartWindow {
  const day = now.getDay(); // 0=Sun
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((day + 6) % 7));
  monday.setHours(0, 0, 0, 0);

  switch (window) {
    case "this_week": {
      const end = new Date(monday);
      end.setDate(monday.getDate() + 7);
      return { start: monday, end, label: "this week" };
    }
    case "last_week": {
      const start = new Date(monday);
      start.setDate(monday.getDate() - 7);
      return { start, end: monday, label: "last week" };
    }
    case "this_month": {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      return { start, end, label: "this month" };
    }
    case "last_month": {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 1);
      return { start, end, label: "last month" };
    }
    case "this_year": {
      const start = new Date(now.getFullYear(), 0, 1);
      const end = new Date(now.getFullYear() + 1, 0, 1);
      return { start, end, label: "this year" };
    }
    case "last_30_days":
    default: {
      const start = new Date(now);
      start.setDate(now.getDate() - 30);
      return { start, end: now, label: "last 30 days" };
    }
  }
}
