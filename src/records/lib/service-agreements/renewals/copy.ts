/**
 * The renewal ask as the customer reads it, for the owner's review ("The text
 * each customer gets"). The messaging side sends the real text and renders it with
 * the same rules in `src/lib/renewals/renewal-copy.ts`. Both sides test the
 * wording word for word, so change them together.
 *
 * Rules: sounds like a person, one question, no "reply
 * KEYWORD", no "stop" or "cancel", no em dashes.
 */

export type RenewalAskInput = {
  firstName: string | null;
  businessName: string;
  planName: string;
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

/** "Mowing every 2 weeks" reads "your mowing every 2 weeks"; "HOA mowing" keeps its capitals. */
export function planPhrase(planName: string): string {
  const name = planName.replace(/\s+/g, " ").trim();
  if (name.length > 1 && /[A-Z]/.test(name[0]!) && /[a-z]/.test(name[1]!)) {
    return name[0]!.toLowerCase() + name.slice(1);
  }
  return name;
}

/**
 * December's one ask. It names the new price only, never the old one: a yes to it is consent at that price.
 */
export function renewalAskText(input: RenewalAskInput): string {
  const hello = input.firstName?.trim() ? `Hi ${input.firstName.trim()}` : "Hi";
  return [
    `${hello}, it's ${input.businessName.trim()}.`,
    `Your ${planPhrase(input.planName)} can start back ${renewalVisitDay(input.firstVisitAt, input.timeZone)} at ${renewalMoney(input.newPriceCents)} a visit.`,
    "Would you like us to keep your spot?",
    `Just let us know by ${renewalDeadline(input.respondBy, input.timeZone)}.`,
  ].join(" ");
}

/** The first word of a customer's name, for "Hi Marcus". */
export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}
