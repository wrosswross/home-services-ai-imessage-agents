/**
 * Turn a booking page's services into quote form lines. Shared by the quote
 * form settings (a starting list the owner edits) and admin owner setup (a
 * live form on a done-for-you page, so it never ships without one).
 */

import { formatMoney } from "@/records/lib/format/money";
import { CUSTOM_QUIZ_LIMITS } from "@/records/lib/quote-quiz/custom";

export type QuoteSourceService = {
  name: string;
  pricingType: "flat" | "hourly" | "per_unit" | "starts_at";
  basePriceCents: number;
  unitLabel?: string | null;
};

export type QuoteListLine = {
  label: string;
  range: [number, number];
  note: string | null;
};

export type QuoteListItem = QuoteListLine & {
  sizes: Array<{ label: string; range: [number, number] }>;
};

const dollars = (cents: number) => formatMoney(cents, { cents: cents % 100 !== 0 });

/**
 * One service as a quote line: a set price stays as is, a "from" price starts
 * as that price, and a quote-only service is price by text. An hourly or
 * per-unit rate isn't a job price (adding "$60" to a total would quote one
 * hour), so it is price by text with the rate in the note.
 */
export function quoteLineFromService(service: QuoteSourceService): QuoteListLine {
  const cents = Math.max(0, service.basePriceCents);
  const label = service.name.slice(0, CUSTOM_QUIZ_LIMITS.label);
  if (service.pricingType === "hourly" || service.pricingType === "per_unit") {
    const unitLabel = service.unitLabel?.trim();
    const unit =
      service.pricingType === "hourly"
        ? "per hour"
        : !unitLabel
          ? "each"
          : /^(per|each|a|an)\b/i.test(unitLabel)
            ? unitLabel
            : `per ${unitLabel}`;
    return {
      label,
      range: [0, 0],
      note: cents > 0 ? `${dollars(cents)} ${unit}`.slice(0, CUSTOM_QUIZ_LIMITS.note) : null,
    };
  }
  return { label, range: [cents, cents], note: null };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Mowing: up to 1/2 acre" -> ["Mowing", "Up to 1/2 acre"]; null without a prefix. */
function splitSizedName(name: string): [string, string] | null {
  const at = name.indexOf(": ");
  if (at <= 0) return null;
  const prefix = name.slice(0, at).trim();
  const size = name.slice(at + 2).trim();
  return prefix && size ? [prefix, capitalize(size)] : null;
}

/**
 * A live quote form's lines from the booking page's services. Services that
 * share a "Name: size" prefix and have a price become one line with sizes
 * ("Firewood: half cord" + "Firewood: full cord" -> Firewood, Half cord / Full
 * cord), so the customer picks one instead of adding both. A "from" price
 * gets "and up" in the note so the form never reads as a firm price.
 */
export function quoteItemsFromServices(services: readonly QuoteSourceService[]): QuoteListItem[] {
  const priced = (s: QuoteSourceService) =>
    (s.pricingType === "flat" || s.pricingType === "starts_at") && s.basePriceCents > 0;

  const groupCounts = new Map<string, number>();
  for (const s of services) {
    const parts = splitSizedName(s.name);
    if (parts && priced(s)) groupCounts.set(parts[0], (groupCounts.get(parts[0]) ?? 0) + 1);
  }

  const items: QuoteListItem[] = [];
  const groups = new Map<string, QuoteListItem>();
  const groupFromNotes = new Map<string, string[]>();
  for (const s of services) {
    const parts = splitSizedName(s.name);
    if (parts && priced(s) && (groupCounts.get(parts[0]) ?? 0) >= 2) {
      const [prefix, sizeLabel] = parts;
      let item = groups.get(prefix);
      if (!item) {
        item = {
          label: prefix.slice(0, CUSTOM_QUIZ_LIMITS.label),
          range: [0, 0],
          note: null,
          sizes: [],
        };
        groups.set(prefix, item);
        items.push(item);
      }
      if (item.sizes.length < CUSTOM_QUIZ_LIMITS.sizes) {
        const cents = s.basePriceCents;
        item.sizes.push({
          label: sizeLabel.slice(0, CUSTOM_QUIZ_LIMITS.sizeLabel),
          range: [cents, cents],
        });
        if (s.pricingType === "starts_at") {
          const notes = groupFromNotes.get(prefix) ?? [];
          notes.push(`${sizeLabel} is ${dollars(cents)} and up`);
          groupFromNotes.set(prefix, notes);
        }
      }
      continue;
    }
    const line = quoteLineFromService(s);
    const note = s.pricingType === "starts_at" && s.basePriceCents > 0 ? "and up" : line.note;
    items.push({ ...line, note, sizes: [] });
  }

  for (const [prefix, item] of groups) {
    const lows = item.sizes.map((size) => size.range[0]);
    const highs = item.sizes.map((size) => size.range[1]);
    item.range = [Math.min(...lows), Math.max(...highs)];
    const notes = groupFromNotes.get(prefix);
    if (notes?.length) item.note = notes.join(", ").slice(0, CUSTOM_QUIZ_LIMITS.note);
  }

  return items.slice(0, CUSTOM_QUIZ_LIMITS.items);
}
