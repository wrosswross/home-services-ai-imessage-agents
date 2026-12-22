// Texts for the weekly route: the day-ahead
// text to a customer whose plan visit moves to another day, Vinny's replies
// when they ask for a different day, and the owner's Needs You lines.
//
// Rules: sound like a person, ask one question, no "reply KEYWORD",
// never "stop" or "cancel", no em dashes. The move is lasting (their street's
// day is the same every week), so the text says "starting this week".

export const CHANGE_OR_END_LINE = "To make a change or end your plan, just text us.";

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export function weekdayName(index: number): Weekday {
  return WEEKDAYS[((index % 7) + 7) % 7]!;
}

const plural = (index: number) => `${weekdayName(index)}s`;

export type DayAheadCopyInput = {
  firstName: string | null;
  businessName: string;
  serviceName: string | null;
  fromWeekday: number;
  toWeekday: number;
  /** The new day is tomorrow for the customer: "Starting tomorrow". */
  startsTomorrow?: boolean;
};

export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  if (!first || first.toLowerCase() === "customer") return null;
  return first;
}

/** "mow" for lawn work, otherwise "come by". */
export function visitVerb(serviceName: string | null): string {
  return serviceName && /\b(mow|mowing|lawn|grass|yard)\b/i.test(serviceName) ? "mow" : "come by";
}

/**
 * The day-ahead text: "Hi
 * Ruth, it's Ridgeline Lawn & Wash. Starting tomorrow we'll mow on Mondays
 * instead of Wednesdays, since we're on your street that day. Do Mondays work
 * for you?" The move is lasting, so the days are plural.
 */
export function dayAheadText(input: DayAheadCopyInput): string {
  const hi = input.firstName ? `Hi ${input.firstName}` : "Hi";
  const when = input.startsTomorrow ? "Starting tomorrow" : "Starting this week";
  return (
    `${hi}, it's ${input.businessName}. ` +
    `${when} we'll ${visitVerb(input.serviceName)} on ${plural(input.toWeekday)} instead of ${plural(input.fromWeekday)}, ` +
    `since we're on your street that day. Do ${plural(input.toWeekday)} work for you?`
  );
}

/** Their asked-for day fit the route, so it's done. */
export function requestFitReply(weekday: number): string {
  return `No problem, we'll keep you on ${plural(weekday)}. See you then.`;
}

/** The owner allowed the day they asked for. */
export function requestAllowedReply(weekday: number): string {
  return `Good news, ${plural(weekday)} work for us. We'll see you then.`;
}

/** The owner kept them on their street's day. */
export function requestKeptReply(input: { requestedWeekday: number; keptWeekday: number }): string {
  return (
    `Sorry, we can't make ${plural(input.requestedWeekday)} work right now, ` +
    `so we'll stay with ${plural(input.keptWeekday)}. ${CHANGE_OR_END_LINE}`
  );
}

/** Needs You: "Kim Vo asked for Thursdays" and the one-line why. */
export function routeRequestTaskCopy(input: {
  customerName: string;
  requestedWeekday: number;
  currentWeekday: number;
  extraMinutes: number | null;
}): { title: string; preview: string; allowLabel: string; keepLabel: string } {
  const asked = weekdayName(input.requestedWeekday);
  const first = firstNameOf(input.customerName);
  const whose = first ? `${first}${first.endsWith("s") ? "'" : "'s"}` : "Their";
  const loop = `${whose} street is on your ${weekdayName(input.currentWeekday)} loop.`;
  const cost =
    input.extraMinutes != null && input.extraMinutes > 0
      ? ` ${asked} adds ${input.extraMinutes} min of driving.`
      : ` You're not out on ${asked}s.`;
  return {
    title: `${input.customerName.trim() || "A customer"} asked for ${asked}s`,
    preview: `${loop}${cost}`,
    allowLabel: `Allow ${asked}`,
    keepLabel: `Keep ${weekdayName(input.currentWeekday)}`,
  };
}
