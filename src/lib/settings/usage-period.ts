/** Calendar-month UTC window for usage rollups (v1 billing period). */
export function getUsagePeriod(referenceDate = new Date()): {
  start: Date;
  end: Date;
} {
  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
  return { start, end };
}
