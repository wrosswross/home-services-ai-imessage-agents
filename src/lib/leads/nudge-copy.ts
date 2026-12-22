// Copy for Vinny's text nudges on a quoted lead (quote nudges at 3 and 7 days). Written as the
// business, one question each, no keyword asks, no stop or cancel wording,
// no em dashes. Pure so the wording is unit-tested and checked by
// customer-copy-rules.test.ts.
//
// The board's day 7 text ends "We have openings next week." It is left out:
// nothing here checks the calendar, and the text must not promise a time the
// owner may not have.

import { firstNameFromDisplayName } from "@/lib/delivery/customer-status-sms";
import { casualServiceName, joinServiceList } from "@/lib/instant-quote/compose-reply";


export type LeadNudgeDay = 3 | 7;

/** Up to three services from the quote, as one phrase ("house wash and driveway"). */
export function nudgeServicePhrase(services: readonly string[]): string {
  const names = services.map(casualServiceName).filter(Boolean);
  if (names.length === 0 || names.length > 3) return "";
  return joinServiceList(names);
}

export function composeLeadNudge(opts: {
  day: LeadNudgeDay;
  customerName: string | null | undefined;
  businessName: string | null | undefined;
  /** Quote line names, in order. */
  services: readonly string[];
}): string {
  const first = firstNameFromDisplayName(opts.customerName);
  const greeting = first ? `Hi ${first}` : "Hi there";
  const what = nudgeServicePhrase(opts.services);

  if (opts.day === 3) {
    const business = opts.businessName?.trim();
    const intro = business ? `${greeting}, it's ${business}.` : `${greeting}.`;
    const quote = what ? `the quote for the ${what}` : "the quote we sent";
    return `${intro} Just checking you got ${quote}. Do you have any questions about it?`;
  }

  return what
    ? `${greeting}, would you still like us to take care of the ${what}?`
    : `${greeting}, would you still like us to go ahead with the quote we sent?`;
}
