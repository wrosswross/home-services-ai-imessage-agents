import { formatMoney } from "@/records/lib/format/money";
import type { CentsRange, Estimate } from "@/records/lib/marketing/trade-landing";

/** Estimates read as round numbers ("$450 to $585"), never "$452.50". */
export function formatEstimateDollars(cents: number): string {
  return formatMoney(Math.round(cents / 500) * 500, { cents: false });
}

/** An owner's own price, exactly: "$35", "$22", "$33.50". */
export function formatExactDollars(cents: number): string {
  return formatMoney(cents, { cents: cents % 100 !== 0 });
}

export function formatExactRange(range: CentsRange): string {
  return range[0] === range[1]
    ? formatExactDollars(range[0])
    : `${formatExactDollars(range[0])} to ${formatExactDollars(range[1])}`;
}

export function formatEstimateRange(range: CentsRange): string {
  return range[0] === range[1]
    ? formatEstimateDollars(range[0])
    : `${formatEstimateDollars(range[0])} to ${formatEstimateDollars(range[1])}`;
}

/**
 * One line for the provider's inbox and notification, in English like the
 * rest of the lead text: "Instant quote: $450 to $585. House wash, 2 stories
 * ($350 to $450); Driveway, 2 cars wide ($150 to $200); 10% bundle discount."
 */
export function describeQuoteEstimate(
  estimate: Estimate,
  label: (key: string) => string,
  /**
   * An owner's own list: their exact prices (not rounded to $5), and a $0
   * line is a "price by text" service, or "walkthrough needed" when the owner
   * prices those after a walkthrough.
   */
  options: { ownList?: boolean; walkthrough?: boolean } = {},
): string {
  const price = (range: CentsRange) =>
    !options.ownList
      ? formatEstimateRange(range)
      : range[1] === 0
        ? options.walkthrough
          ? "walkthrough needed"
          : "price by text"
        : formatExactRange(range);
  const parts = estimate.lines.map((l) => `${label(l.key)} (${price(l.range)})`);
  if (estimate.discountPct > 0) parts.push(`${estimate.discountPct}% bundle discount`);
  const head = `Instant quote: ${price(estimate.total)}.`;
  return parts.length ? `${head} ${parts.join("; ")}.` : head;
}
