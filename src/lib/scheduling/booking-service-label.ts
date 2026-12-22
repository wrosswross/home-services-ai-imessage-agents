// How customer-facing copy names a booked job.
//
// The owner's own words win: a job the owner typed as "Two Maintenance Washes"
// must never reach the customer as the marketplace category ("Pressure
// Washing") or, worse, the catch-all "Other". Composers that print a job name
// to a customer resolve it here so every text agrees.

/** Category names too generic to show a customer; fall through instead. */
const GENERIC_SERVICE_LABELS = new Set(["other"]);

const usableLabel = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (GENERIC_SERVICE_LABELS.has(trimmed.toLowerCase())) return null;
  return trimmed;
};

/**
 * The job's customer-facing name: the booking's custom name, then the
 * provider's menu item, then the category. Null when none is usable (callers
 * fall back to wording like "your appointment").
 */
export function resolveBookingServiceLabel(opts: {
  customServiceName?: string | null;
  providerServiceName?: string | null;
  categoryName?: string | null;
}): string | null {
  return (
    usableLabel(opts.customServiceName) ??
    usableLabel(opts.providerServiceName) ??
    usableLabel(opts.categoryName)
  );
}
