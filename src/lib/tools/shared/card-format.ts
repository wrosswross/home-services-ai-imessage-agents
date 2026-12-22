// Display strings for chat cards. Cards show text exactly as sent, so these
// match village's formatters in English ("$1,090", "1:00 PM", "Thu, Oct 1")
// and use the owner's locale for dates and times otherwise. Money stays US
// dollars in en-US form, as on every Village screen.
//
// Booking times are wall-clock digits in UTC fields: read them as UTC.

import { localeTagForLanguage } from "@/lib/locale/types";
import { cardText, type CardLanguage } from "@/lib/tools/shared/card-copy";

const DAY_MS = 24 * 60 * 60 * 1000;

/** "$2,140" for whole dollars, "$85.50" otherwise. */
export function cardMoney(cents: number): string {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(cents / 100);
}

/** "1:00 PM" (en), "1:00 p.m." (es), "13:00" (uk) from a wall-clock slot. */
export function cardClock(wall: Date, language: CardLanguage = "en"): string {
  return new Intl.DateTimeFormat(localeTagForLanguage(language), {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(wall);
}

const dayKey = (d: Date): number => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** Whole days from `wallNow`'s date to `wall`'s date. */
export function daysFrom(wall: Date, wallNow: Date): number {
  return Math.round((dayKey(wall) - dayKey(wallNow)) / DAY_MS);
}

/** "Today", "Tomorrow" or "Fri, Nov 28", comparing wall-clock dates. */
export function cardDay(wall: Date, wallNow: Date, language: CardLanguage = "en"): string {
  const diff = daysFrom(wall, wallNow);
  if (diff === 0) return cardText(language, "today");
  if (diff === 1) return cardText(language, "tomorrow");
  return wall.toLocaleDateString(localeTagForLanguage(language), {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Long weekday name: "Thursday", "jueves", "четвер". */
export function cardWeekday(wall: Date, language: CardLanguage = "en"): string {
  return wall.toLocaleDateString(localeTagForLanguage(language), {
    weekday: "long",
    timeZone: "UTC",
  });
}

/**
 * Month name for "customer since March": "March", "marzo", and the genitive
 * "березня" that Ukrainian needs after "з". Adds the year when it is not this year.
 */
export function cardMonth(date: Date, now: Date, language: CardLanguage = "en"): string {
  const tag = localeTagForLanguage(language);
  const sameYear = date.getUTCFullYear() === now.getUTCFullYear();
  const year = sameYear ? "" : ` ${date.getUTCFullYear()}`;
  if (language === "uk") {
    // Only the day-and-month form gives the genitive month.
    const month = new Intl.DateTimeFormat(tag, { day: "numeric", month: "long", timeZone: "UTC" })
      .formatToParts(date)
      .find((part) => part.type === "month")?.value;
    return `${month ?? ""}${year}`;
  }
  return `${date.toLocaleDateString(tag, { month: "long", timeZone: "UTC" })}${year}`;
}
