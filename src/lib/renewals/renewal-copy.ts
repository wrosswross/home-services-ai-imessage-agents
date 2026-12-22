// The texts a customer gets about renewing their plan.
// Village shows the ask in the owner's review with the same
// rules (village src/lib/service-agreements/renewals/copy.ts). Both sides test
// the wording word for word, so change them together.
//
// Rules: sound like a person, ask one question, no "reply KEYWORD",
// never "stop" or "cancel", no em dashes. When a change or an end needs
// explaining, say "To make a change or end your plan, just text us."

export const CHANGE_OR_END_LINE = "To make a change or end your plan, just text us.";

export type RenewalCopyInput = {
  firstName: string | null;
  businessName: string;
  /** The plan as the owner named it, e.g. "Mowing every 2 weeks". */
  planName: string;
  /** The service word for the reminder, e.g. "Mowing". Falls back to the plan name. */
  serviceName?: string | null;
  firstVisitAt: Date;
  newPriceCents: number;
  oldPriceCents: number;
  respondBy: Date;
  timeZone: string;
};

/** "$89", or "$89.50" when there are cents. */
export function renewalMoney(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars)
    ? `$${dollars.toLocaleString("en-US")}`
    : `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function zoned(date: Date, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(date);
  }
}

/** "Tue, Mar 2" */
export function renewalVisitDay(date: Date, timeZone: string): string {
  return zoned(date, timeZone, { weekday: "short", month: "short", day: "numeric" });
}

/** "Feb 15" */
export function renewalDeadline(date: Date, timeZone: string): string {
  return zoned(date, timeZone, { month: "short", day: "numeric" });
}

/** "Tuesday" */
function weekday(date: Date, timeZone: string): string {
  return zoned(date, timeZone, { weekday: "long" });
}

/** "Mowing every 2 weeks" reads "your mowing every 2 weeks"; "HOA mowing" keeps its capitals. */
export function planPhrase(planName: string): string {
  const name = planName.replace(/\s+/g, " ").trim();
  if (name.length > 1 && /[A-Z]/.test(name[0]!) && /[a-z]/.test(name[1]!)) {
    return name[0]!.toLowerCase() + name.slice(1);
  }
  return name;
}

export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}

function hello(firstName: string | null): string {
  return firstName?.trim() ? `Hi ${firstName.trim()}` : "Hi";
}

/**
 * December's one ask. It names the new price only, never the old one: a yes to it is consent at that price.
 */
export function renewalAskText(input: RenewalCopyInput): string {
  return [
    `${hello(input.firstName)}, it's ${input.businessName.trim()}.`,
    `Your ${planPhrase(input.planName)} can start back ${renewalVisitDay(input.firstVisitAt, input.timeZone)} at ${renewalMoney(input.newPriceCents)} a visit.`,
    "Would you like us to keep your spot?",
    `Just let us know by ${renewalDeadline(input.respondBy, input.timeZone)}.`,
  ].join(" ");
}

/**
 * The one reminder, Feb 8, only to those who haven't answered. When the price
 * changed it names the new price (a yes to it re-authorizes a saved card),
 * still with no mention of the old one.
 */
export function renewalReminderText(input: RenewalCopyInput): string {
  const service = planPhrase(input.serviceName?.trim() || input.planName);
  const price =
    input.newPriceCents !== input.oldPriceCents ? ` at ${renewalMoney(input.newPriceCents)} a visit` : "";
  return [
    `${hello(input.firstName)}, it's ${input.businessName.trim()} again.`,
    `Would you like us to keep your ${weekday(input.firstVisitAt, input.timeZone)} ${service} spot this season${price}?`,
    `Just let us know by ${renewalDeadline(input.respondBy, input.timeZone)}.`,
  ].join(" ");
}

/** After a yes: when they start. */
export function renewalYesReply(input: { firstVisitAt: Date; timeZone: string }): string {
  return `You're set for ${renewalVisitDay(input.firstVisitAt, input.timeZone)}. We'll text you the day before.`;
}

/** "every 2 weeks", "every week", "every month" */
export function cadencePhrase(change: { frequency: "weekly" | "monthly"; interval: number }): string {
  const unit = change.frequency === "weekly" ? "week" : "month";
  return change.interval <= 1 ? `every ${unit}` : `every ${change.interval} ${unit}s`;
}

/**
 * The owner's offer after a customer asked for a change or said no (Needs
 * You): their spot at this price (and cadence), starting on the first visit,
 * and the day to answer by. Their yes renews it.
 */
export function renewalOfferText(
  input: RenewalCopyInput & { change?: { frequency: "weekly" | "monthly"; interval: number } | null },
): string {
  const what = input.change
    ? `${planPhrase(input.serviceName?.trim() || input.planName)} ${cadencePhrase(input.change)}`
    : planPhrase(input.planName);
  return [
    `${hello(input.firstName)}, it's ${input.businessName.trim()}.`,
    `We can keep your ${what} at ${renewalMoney(input.newPriceCents)} a visit, starting ${renewalVisitDay(input.firstVisitAt, input.timeZone)}.`,
    "Would you like us to keep your spot?",
    `Just let us know by ${renewalDeadline(input.respondBy, input.timeZone)}.`,
  ].join(" ");
}
