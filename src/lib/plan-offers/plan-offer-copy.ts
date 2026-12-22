// The texts for Vinny's plan offer after a one-time job. Rules: sound like a person, one question,
// no "reply KEYWORD", never "stop" or "cancel", no em dashes.

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { planPhrase, renewalMoney } from "@/lib/renewals/renewal-copy";

export type PlanOfferFrequency =
  | "weekly"
  | "every_2_weeks"
  | "every_3_weeks"
  | "every_4_weeks"
  | "monthly";

const CADENCE: Record<PlanOfferFrequency, string> = {
  weekly: "every week",
  every_2_weeks: "every 2 weeks",
  every_3_weeks: "every 3 weeks",
  every_4_weeks: "every 4 weeks",
  monthly: "every month",
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WEEKDAYS_PLURAL = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
];

export function isPlanOfferFrequency(value: unknown): value is PlanOfferFrequency {
  return typeof value === "string" && value in CADENCE;
}

export type PlanOfferAskInput = {
  firstName: string | null;
  businessName: string;
  serviceName: string;
  frequency: PlanOfferFrequency;
  pricePerVisitCents: number;
  seasonStartMonth: number | null;
  seasonEndMonth: number | null;
  /** Off season now: "next season". */
  nextSeason: boolean;
};

/**
 * "Hi Sam, it's Ridgeline Lawn & Wash. Would you like us to take care of your
 * lawn mowing every 2 weeks next season? It's $85 a visit, March to November,
 * and you can skip anytime."
 */
export function planOfferAskText(input: PlanOfferAskInput): string {
  // Owner-typed names go into a customer text: no dashes in them.
  const firstName = stripEmDashes(input.firstName?.trim() ?? "");
  const businessName = stripEmDashes(input.businessName.trim());
  const serviceName = stripEmDashes(input.serviceName.trim());
  const hi = firstName ? `Hi ${firstName}, it's` : "Hi, it's";
  const when = `${CADENCE[input.frequency]}${input.nextSeason ? " next season" : ""}`;
  const season =
    input.seasonStartMonth && input.seasonEndMonth
      ? `, ${MONTHS[input.seasonStartMonth - 1]} to ${MONTHS[input.seasonEndMonth - 1]}`
      : "";
  return (
    `${hi} ${businessName}. Would you like us to take care of your ${planPhrase(serviceName)} ${when}? ` +
    `It's ${renewalMoney(input.pricePerVisitCents)} a visit${season}, and you can skip anytime.`
  );
}

/** "Great. You can confirm Tuesdays and save a card here: village.example.com/p/k3x9" */
export function planOfferYesReply(input: {
  streetWeekday: number | null;
  cardAvailable: boolean;
  url: string;
}): string {
  const confirm =
    input.streetWeekday != null && WEEKDAYS_PLURAL[input.streetWeekday]
      ? `confirm ${WEEKDAYS_PLURAL[input.streetWeekday]}`
      : "confirm your first visit";
  const then = input.cardAvailable ? "save a card" : "start your plan";
  return `Great. You can ${confirm} and ${then} here: ${input.url}`;
}

/** A no gets a thank-you and nothing else. */
export const PLAN_OFFER_NO_REPLY = "No problem at all. Thanks again for having us out.";
