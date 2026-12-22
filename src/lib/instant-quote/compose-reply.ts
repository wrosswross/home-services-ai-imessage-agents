// Copy for the first text after a customer finishes a provider's instant quote
// (the hosted quote quiz). Written as the business, like the landing page
// promises: "Hi Dana, it's Peachtree Pressure Co. We got your quote request
// for house siding and driveway. Your estimate is ..."
//
// Two shapes, one booking path per lead:
// - The customer picked a time in the quiz: confirm that time and what happens
//   next. Never offer or ask for a time, so the text does not open a second
//   way to book the same job.
// - No pick: offer the next open times and ask if either works.
// With no estimate (a request from the owner's own website form, or every
// service is price by text) the text says the request came in and the owner
// will text a price, then asks what day works. With no service named either
// (a contact form message), it only says the message came in.
//
// An owner who prices unpriced services after a walkthrough (`walkthrough`)
// gets "we'll set up a quick walkthrough" instead of a price by text. On a
// mixed quote, the services the estimate leaves out (`unpricedServices`) get
// one sentence so none goes unmentioned.
//
// Plus a short follow-up when the quiz pick lands after the no-pick text went
// out (it tells them not to pick again by text), and the reply when a quiz
// pick arrives after a time was already held by text (the held time stands).
//
// Pure module so the wording is unit-tested. English only. No em dashes
// (customer copy).

import { firstNameFromDisplayName } from "@/lib/delivery/customer-status-sms";

/** Longer lists read as a wall of text; the provider sees every line anyway. */
const MAX_SERVICES_LISTED = 6;

/** "a", "a and b", "a, b, and c". */
export function joinServiceList(services: readonly string[]): string {
  const items = services
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_SERVICES_LISTED);
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function introFor(
  customerName: string | null | undefined,
  businessName: string | null | undefined,
) {
  const first = firstNameFromDisplayName(customerName);
  const greeting = first ? `Hi ${first}` : "Hi there";
  const business = businessName?.trim();
  return business ? `${greeting}, it's ${business}.` : `${greeting}.`;
}

const PRICE_TO_FOLLOW = "We'll text you a price soon.";

/**
 * First reply to a new lead with no price yet: "Thanks
 * for asking about mowing every 2 weeks at 31 Brook Ln. What day of the week
 * works best for you?" One question, no price promise.
 */
function thanksForAsking(services: readonly string[], addressLine1: string | null | undefined): string {
  const list = joinServiceList(services.map(casualServiceName));
  const street = addressLine1?.trim();
  return `Thanks for asking about ${list}${street ? ` at ${street}` : ""}. What day of the week works best for you?`;
}

/** "House Wash" reads as "house wash" mid-sentence; "HVAC tune-up" keeps its caps. */
export function casualServiceName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  return trimmed
    .split(/\s+/)
    .map((word) => (/^[A-Z][a-z'-]*$/.test(word) ? word.toLowerCase() : word))
    .join(" ");
}
const WALKTHROUGH_TO_FOLLOW =
  "We'll set up a quick walkthrough to see the job and give you a price.";

/** "We'll price deck staining after a walkthrough." for the services the estimate leaves out. */
function unpricedLine(
  unpriced: readonly string[] | undefined,
  walkthrough: boolean,
  who: string | null = null,
): string {
  const list = joinServiceList(unpriced ?? []);
  if (!list) return "";
  const subject = who ? `${who} will` : "We'll";
  return walkthrough
    ? ` ${subject} price ${list} after a walkthrough.`
    : ` ${subject} text you a price for ${list}.`;
}

/**
 * Compose the instant quote text-back. `estimate` is a range like "$450 to
 * $585"; without one the text acknowledges the request instead.
 */
export function composeInstantQuoteReply(opts: {
  customerName: string | null | undefined;
  businessName: string | null | undefined;
  estimate?: string | null;
  openTimeLabels: readonly string[];
  /** Short service names from the quiz ("house siding", "driveway"). */
  services?: readonly string[];
  /** The time the customer requested in the quiz, e.g. "Tuesday at 9 AM". */
  heldTimeLabel?: string | null;
  /** Picked services with no price, which `estimate` leaves out. */
  unpricedServices?: readonly string[];
  /** The owner prices unpriced services after a walkthrough, not by text. */
  walkthrough?: boolean;
  /** Street address from the form, e.g. "31 Brook Ln". */
  addressLine1?: string | null;
}): string {
  const intro = introFor(opts.customerName, opts.businessName);
  const walkthrough = opts.walkthrough === true;
  const estimate = opts.estimate?.trim();
  const services = joinServiceList(opts.services ?? []);
  const held = opts.heldTimeLabel?.trim();

  if (!estimate) {
    // No service named: a contact form message, which may be a question
    // rather than a job, so no price or scheduling promise.
    if (!services && !held)
      return `${intro} We got your message and will text you back soon.`;
    const received = services
      ? `We got your request for ${services}.`
      : "We got your request.";
    if (walkthrough) {
      if (held) {
        return (
          `${intro} ${received} You picked ${held} online for a walkthrough, so that time is set aside for you. ` +
          "We'll see the job then and give you a price. We'll text you once the time is confirmed."
        );
      }
      return `${intro} ${received} ${WALKTHROUGH_TO_FOLLOW} What day works best for you?`;
    }
    if (held) {
      return (
        `${intro} ${received} You picked ${held} online, so that time is set aside for you. ` +
        "We'll text you a price and confirm the time soon."
      );
    }
    // Every shape without a service named returned above.
    return `${intro} ${thanksForAsking(opts.services ?? [], opts.addressLine1)}`;
  }

  const extra = unpricedLine(opts.unpricedServices, walkthrough);

  if (held) {
    const received = services
      ? `We got your quote request for ${services}.`
      : "We got your quote request.";
    return (
      `${intro} ${received} Your estimate is ${estimate}.${extra} ` +
      `You picked ${held} online, so that time is set aside for you. ` +
      "We'll text you once it's confirmed, and we'll confirm the exact price when we see the job."
    );
  }

  const quote = services
    ? `We got your quote request for ${services}. Your estimate is ${estimate}.`
    : `Your instant quote estimate is ${estimate}.`;
  const confirm = "We'll confirm the exact price when we see the job.";

  const [a, b] = opts.openTimeLabels;
  let ask: string;
  if (a && b) {
    ask = `I have ${a} or ${b} open. Would either of those work for your schedule?`;
  } else if (a) {
    ask = `I have ${a} open. Does that work for your schedule?`;
  } else {
    ask = "What day works best for your schedule?";
  }

  return `${intro} ${quote}${extra} ${confirm} ${ask}`;
}

/**
 * "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant)." The text comes
 * from Village's agent, so it says so up front instead of posing as the owner.
 */
function directIntroFor(opts: {
  customerName: string | null | undefined;
  ownerFirstName: string | null | undefined;
  businessName: string | null | undefined;
}): string {
  const first = firstNameFromDisplayName(opts.customerName);
  const greeting = first ? `Hi ${first}` : "Hi there";
  const owner = firstNameFromDisplayName(opts.ownerFirstName);
  const business = opts.businessName?.trim();
  if (owner && business)
    return `${greeting}, it's ${business} (${owner}'s assistant).`;
  if (business) return `${greeting}, it's ${business}.`;
  if (owner) return `${greeting}, it's ${owner}'s assistant.`;
  return `${greeting}.`;
}

/** Price first: "Your house wash runs $450 to $585." */
function directPriceLine(
  services: readonly string[] | undefined,
  estimate: string,
): string {
  const items = (services ?? []).map((s) => s.trim()).filter(Boolean);
  const list = joinServiceList(items);
  if (!list) return `Your estimate is ${estimate}.`;
  return `Your ${list} ${items.length > 1 ? "run" : "runs"} ${estimate}.`;
}

/**
 * The instant quote text-back for an owner on firstReplyMode=direct: one
 * one-on-one text from the business's assistant, naming the owner, price
 * first. Same two shapes as composeInstantQuoteReply (held time
 * vs offered times), so a quiz pick is never offered a second way to book.
 */
export function composeDirectInstantQuoteReply(opts: {
  customerName: string | null | undefined;
  ownerFirstName: string | null | undefined;
  businessName: string | null | undefined;
  estimate?: string | null;
  openTimeLabels: readonly string[];
  services?: readonly string[];
  heldTimeLabel?: string | null;
  /** Picked services with no price, which `estimate` leaves out. */
  unpricedServices?: readonly string[];
  /** The owner prices unpriced services after a walkthrough, not by text. */
  walkthrough?: boolean;
  /** Street address from the form, e.g. "31 Brook Ln". */
  addressLine1?: string | null;
}): string {
  const intro = directIntroFor(opts);
  const held = opts.heldTimeLabel?.trim();
  const estimate = opts.estimate?.trim();
  const walkthrough = opts.walkthrough === true;

  if (!estimate) {
    const list = joinServiceList(opts.services ?? []);
    const owner = firstNameFromDisplayName(opts.ownerFirstName);
    if (!list && !held) {
      return `${intro} Got your message. ${owner ? `${owner} will` : "We'll"} text you back soon.`;
    }
    const received = list
      ? `Got your request for ${list}.`
      : "Got your request.";
    if (walkthrough) {
      if (held) {
        return (
          `${intro} ${received} You picked ${held} online for a walkthrough, so that time is set aside for you. ` +
          `${owner ? `${owner} will` : "We'll"} see the job then and give you a price. I'll text you once the time is confirmed.`
        );
      }
      const walkNext = owner
        ? `${owner} will set up a quick walkthrough to see the job and give you a price.`
        : WALKTHROUGH_TO_FOLLOW;
      return `${intro} ${received} ${walkNext} What day works for you?`;
    }
    const priceNext = owner
      ? `${owner} will text you a price soon.`
      : PRICE_TO_FOLLOW;
    if (held) {
      return (
        `${intro} ${received} You picked ${held} online, so that time is set aside for you. ` +
        `${priceNext} I'll text you once the time is confirmed.`
      );
    }
    return `${intro} ${thanksForAsking(opts.services ?? [], opts.addressLine1)}`;
  }

  const price =
    directPriceLine(opts.services, estimate) +
    unpricedLine(
      opts.unpricedServices,
      walkthrough,
      firstNameFromDisplayName(opts.ownerFirstName),
    );

  if (held) {
    return (
      `${intro} ${price} You picked ${held} online, so that time is set aside for you. ` +
      "I'll text you once it's confirmed. The exact price gets set when we see the job."
    );
  }

  // The assistant offers the owner's calendar, so the times are the owner's.
  const holder = firstNameFromDisplayName(opts.ownerFirstName) ?? "We";
  const has = holder === "We" ? "have" : "has";
  const [a, b] = opts.openTimeLabels;
  const ask =
    a && b
      ? `${holder} ${has} ${a} or ${b} open. Want one?`
      : a
        ? `${holder} ${has} ${a} open. Does that work?`
        : "What day works for you?";
  return `${intro} ${price} ${ask}`;
}

export type MoveToGroupTrigger =
  "time_picked" | "customer_asked_for_person" | "owner_asked";

/**
 * The one line the customer sees when a direct chat becomes a group with the
 * owner. It opens a new group thread on their phone, so it names the business
 * to say who this is.
 */
export function composeMoveToGroupLine(opts: {
  trigger: MoveToGroupTrigger;
  ownerFirstName: string | null | undefined;
  businessName: string | null | undefined;
  timeLabel?: string | null;
}): string {
  const owner = firstNameFromDisplayName(opts.ownerFirstName);
  const business = opts.businessName?.trim();
  const who =
    owner && business
      ? `${owner} from ${business}`
      : (owner ?? business ?? "the owner");
  const time = opts.timeLabel?.trim();
  if (opts.trigger === "time_picked") {
    return time
      ? `Adding ${who} so you two can lock in ${time}.`
      : `Adding ${who} so you two can lock it in.`;
  }
  return `Adding ${who} so you two can talk directly.`;
}

const thanksFor = (customerName: string | null | undefined) => {
  const first = firstNameFromDisplayName(customerName);
  return first ? `Thanks, ${first}.` : "Thanks.";
};

/** Follow-up when the customer's quiz pick arrives after the no-pick text went out. */
export function composeInstantQuoteHoldFollowUp(opts: {
  customerName: string | null | undefined;
  heldTimeLabel: string;
}): string {
  return (
    `${thanksFor(opts.customerName)} You picked ${opts.heldTimeLabel.trim()} online, ` +
    "so that time is set aside for you and there's no need to pick one here. " +
    "We'll text you once it's confirmed."
  );
}

/** A quiz pick for a different time after one was already held: the held time stands. */
export function composeInstantQuoteHoldChangeReply(opts: {
  customerName: string | null | undefined;
  heldTimeLabel: string;
  requestedTimeLabel: string;
}): string {
  return (
    `${thanksFor(opts.customerName)} You already have ${opts.heldTimeLabel.trim()} set aside with us, ` +
    `so we didn't book a second time. We'll check whether ${opts.requestedTimeLabel.trim()} works instead ` +
    "and text you to confirm."
  );
}
