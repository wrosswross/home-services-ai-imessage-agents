import type { PricingType } from "@/records/db/client";
import { formatMoney } from "@/records/lib/format/money";

// Plain words for change previews read back to an owner over text or in
// Claude. No arrows or dashes: "from $150 to $175".

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function dayName(dayOfWeek: number): string {
  return DAY_NAMES[dayOfWeek] ?? `Day ${dayOfWeek}`;
}

/** "$150" for whole dollars, "$12.50" otherwise. */
export function moneyLabel(cents: number): string {
  return formatMoney(cents, { cents: cents % 100 !== 0 });
}

/** "$150 flat", "$45 an hour", "$2 per sq ft", "from $150", "quote only". */
export function priceLabel(
  basePriceCents: number,
  pricingType: PricingType,
  unitLabel: string | null,
): string {
  const amount = moneyLabel(basePriceCents);
  switch (pricingType) {
    case "flat":
      return `${amount} flat`;
    case "hourly":
      return `${amount} an hour`;
    case "per_unit":
      return `${amount} per ${unitLabel?.trim() || "unit"}`;
    case "starts_at":
      return basePriceCents > 0 ? `from ${amount}` : "quote only";
  }
}

/** "09:00" -> "9am", "17:30" -> "5:30pm". */
export function clockLabel(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(":");
  const h = Number(hRaw);
  const m = Number(mRaw);
  const suffix = h >= 12 ? "pm" : "am";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour12}${suffix}` : `${hour12}:${String(m).padStart(2, "0")}${suffix}`;
}

export function rangeLabel(start: string, end: string): string {
  return `${clockLabel(start)} to ${clockLabel(end)}`;
}

/** Quote user text so a blank or trailing space is visible in a preview. */
export function quoted(value: string | null | undefined): string {
  const text = value?.trim();
  return text ? `"${text}"` : "empty";
}
