// One-voice customer status SMS: event kinds, idempotency keys, group opener
// copy, and a few shared body composers. Push path and agent tool side-effects
// must call these instead of inventing a second sentence.

export const CUSTOMER_STATUS_EVENTS = [
  "starts_soon",
  "on_the_way",
  "arrived",
  "running_late",
  "completed",
  "review_request",
  "confirm_24h",
  "document",
  "receipt",
  "status",
] as const;

export type CustomerStatusEvent = (typeof CUSTOMER_STATUS_EVENTS)[number];

export function isCustomerStatusEvent(value: string): value is CustomerStatusEvent {
  return (CUSTOMER_STATUS_EVENTS as readonly string[]).includes(value);
}

/** Shared key family. Village producers and comms tools must use this. */
export function customerStatusIdempotencyKey(
  bookingId: string,
  event: CustomerStatusEvent,
): string {
  return `customer-status:${bookingId}:${event}`;
}

export function isCustomerStatusKey(key: string): boolean {
  return key.startsWith("customer-status:");
}

/** First token of a display name. "Bryce Tran" -> "Bryce". */
export function firstNameFromDisplayName(
  name: string | null | undefined,
): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first || null;
}

/**
 * First bubble when Village opens a customer + provider group.
 *
 * The customer has never seen this number. Name Village as the assistant,
 * name the business, then the provider's first name so the other person in
 * the thread is a human, not a brand. Do not tease a follow-up file.
 */
export function groupOpenerForEvent(
  _event: CustomerStatusEvent,
  businessName: string,
  providerFirstName?: string | null,
): string {
  const business = businessName.trim() || "your provider";
  const person =
    firstNameFromDisplayName(providerFirstName) || business;
  return `Hi, this is Village, an assistant for ${business}. I've started a groupchat with you and ${person}. You can text this thread about scheduling or any questions you may have.`;
}

export function composeOnTheWaySms(opts: {
  businessName: string;
  bodyOverride?: string | null;
}): string {
  if (opts.bodyOverride?.trim()) return opts.bodyOverride.trim();
  const name = opts.businessName.trim() || "Your provider";
  return `${name} is on the way.`;
}

export function composeStartsSoonSms(opts: {
  businessName: string;
  serviceName: string;
  timeLabel: string;
  customerFirstName?: string | null;
  addressLabel?: string | null;
  bodyOverride?: string | null;
}): string {
  if (opts.bodyOverride?.trim()) return opts.bodyOverride.trim();
  const business = opts.businessName.trim() || "Your provider";
  const service = opts.serviceName.trim() || "your visit";
  const when = opts.timeLabel.trim() || "the scheduled time";
  const address = opts.addressLabel?.trim();
  const place = address ? ` at ${address}` : "";
  const sentence = `${business} will arrive${place} around ${when} today for ${service}.`;
  const first = opts.customerFirstName?.trim();
  return first ? `Hi ${first}, ${sentence}` : sentence;
}

export function composeCompletedSms(opts: {
  businessName: string;
  bodyOverride?: string | null;
}): string {
  if (opts.bodyOverride?.trim()) return opts.bodyOverride.trim();
  const name = opts.businessName.trim() || "Your provider";
  return `${name} has completed the service. Let us know if you have any questions.`;
}

export function composeRunningLateSms(opts: {
  customerFirstName: string;
  lateMinutes: number;
  bodyOverride?: string | null;
}): string {
  if (opts.bodyOverride?.trim()) return opts.bodyOverride.trim();
  const name = opts.customerFirstName.trim() || "there";
  return `Hi ${name} - running a little behind, sorry. New ETA: ~${opts.lateMinutes} min.`;
}
