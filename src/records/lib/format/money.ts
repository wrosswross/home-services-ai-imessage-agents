/**
 * The one money formatter for provider and customer UI. Money is stored as
 * integer cents everywhere; never format it with `toFixed` at the call site.
 *
 *   formatMoney(109000)                  -> "$1,090.00"
 *   formatMoney(109000, { cents: false }) -> "$1,090"
 *   formatMoney(-7000)                   -> "-$70.00"
 */
const WITH_CENTS = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const WHOLE_DOLLARS = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

export type FormatMoneyOptions = {
  /** Show cents. Default true. Use false for headline stats and chart axes. */
  cents?: boolean;
  /**
   * ISO 4217 code for money that isn't in dollars (an ad account's currency,
   * read from Meta). Anything but USD shows its code ("CAD 1,090"), so it's
   * never mistaken for dollars. Amounts are still hundredths of the unit.
   */
  currency?: string | null;
};

const otherCurrency = new Map<string, Intl.NumberFormat>();

function currencyFormatter(currency: string, cents: boolean): Intl.NumberFormat | null {
  const key = `${currency}:${cents}`;
  const cached = otherCurrency.get(key);
  if (cached) return cached;
  try {
    const formatter = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      ...(cents ? {} : { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
    });
    otherCurrency.set(key, formatter);
    return formatter;
  } catch {
    return null;
  }
}

export function formatMoney(cents: number, options: FormatMoneyOptions = {}): string {
  const safe = Number.isFinite(cents) ? cents : 0;
  const code = options.currency?.trim().toUpperCase();
  if (code && code !== "USD") {
    const formatter = currencyFormatter(code, options.cents !== false);
    if (formatter) return formatter.format(safe / 100);
  }
  const formatter = options.cents === false ? WHOLE_DOLLARS : WITH_CENTS;
  return formatter.format(safe / 100);
}
