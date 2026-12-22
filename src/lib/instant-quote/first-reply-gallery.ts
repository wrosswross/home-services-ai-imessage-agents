// Pure renderers for the first-reply texts, for a visual gallery and review.
// No I/O: each takes sample data and returns exactly the strings production
// sends, by calling the same composers the send paths use.

import { groupOpenerForEvent } from "@/lib/delivery/customer-status-sms";
import {
  composeDirectInstantQuoteReply,
  composeInstantQuoteReply,
  composeMoveToGroupLine,
  type MoveToGroupTrigger,
} from "@/lib/instant-quote/compose-reply";

export type FirstReplySample = {
  customerName: string;
  ownerFirstName: string | null;
  businessName: string | null;
  /** As the customer saw it, e.g. "$450 to $585". */
  estimate: string;
  services?: string[];
  /** Up to two next open times, e.g. ["Thu 9am", "Fri 2pm"]. */
  openTimeLabels: string[];
  /** Set when the customer picked a time in the quiz before the text went out. */
  heldTimeLabel?: string | null;
};

export const SAMPLE_FIRST_REPLY: FirstReplySample = {
  customerName: "Sarah",
  ownerFirstName: "Reed",
  businessName: "Clearwater Pro Wash",
  estimate: "$450 to $585",
  services: ["house wash"],
  openTimeLabels: ["Thu 9am", "Fri 2pm"],
};

/** The one text a new quote lead gets when the owner is on direct. */
export function renderDirectFirstText(sample: FirstReplySample): string {
  return composeDirectInstantQuoteReply(sample);
}

/** The two texts a new quote lead gets when the owner is on group (today), in order. */
export function renderGroupFirstTexts(sample: FirstReplySample): string[] {
  return [
    groupOpenerForEvent("status", sample.businessName ?? "", sample.ownerFirstName),
    composeInstantQuoteReply(sample),
  ];
}

/**
 * What a new lead with no price gets ("we got your request"), as the send
 * path composes it, for the Meta lead ads test lead preview. Direct sends one
 * text; group sends the opener, then the reply. Services must already be
 * customer-safe (never a form name).
 */
export function renderRequestReceivedTexts(opts: {
  mode: "direct" | "group";
  businessName: string | null;
  ownerFirstName: string | null;
  services: string[];
  addressLine1?: string | null;
}): string[] {
  const sample = {
    customerName: null,
    businessName: opts.businessName,
    ownerFirstName: opts.ownerFirstName,
    estimate: null,
    openTimeLabels: [] as string[],
    services: opts.services,
    addressLine1: opts.addressLine1 ?? null,
  };
  if (opts.mode === "direct") return [composeDirectInstantQuoteReply(sample)];
  return [
    groupOpenerForEvent("status", opts.businessName ?? "", opts.ownerFirstName),
    composeInstantQuoteReply(sample),
  ];
}

/** The one line the customer sees when a direct chat becomes a group, per trigger. */
export function renderMoveToGroupLine(
  sample: Pick<FirstReplySample, "ownerFirstName" | "businessName">,
  trigger: MoveToGroupTrigger,
  timeLabel?: string | null,
): string {
  return composeMoveToGroupLine({ ...sample, trigger, timeLabel });
}

/** Every customer-facing first-reply text for one sample, labelled for a gallery. */
export function renderFirstReplyGallery(
  sample: FirstReplySample = SAMPLE_FIRST_REPLY,
  pickedTimeLabel = sample.openTimeLabels[0] ?? "Thu 9am",
): Array<{ id: string; label: string; texts: string[] }> {
  return [
    { id: "direct_two_times", label: "Direct: first text", texts: [renderDirectFirstText(sample)] },
    {
      id: "direct_one_time",
      label: "Direct: first text, one open time",
      texts: [renderDirectFirstText({ ...sample, openTimeLabels: sample.openTimeLabels.slice(0, 1) })],
    },
    {
      id: "direct_no_times",
      label: "Direct: first text, no open times",
      texts: [renderDirectFirstText({ ...sample, openTimeLabels: [] })],
    },
    {
      id: "direct_held_time",
      label: "Direct: first text, time already picked in the quiz",
      texts: [renderDirectFirstText({ ...sample, heldTimeLabel: sample.heldTimeLabel ?? pickedTimeLabel })],
    },
    {
      id: "move_time_picked",
      label: "Move to group: customer picks or confirms a time",
      texts: [renderMoveToGroupLine(sample, "time_picked", pickedTimeLabel)],
    },
    {
      id: "move_customer_asked_for_person",
      label: "Move to group: customer asks for a person",
      texts: [renderMoveToGroupLine(sample, "customer_asked_for_person")],
    },
    {
      id: "move_owner_asked",
      label: "Move to group: owner asks to be added",
      texts: [renderMoveToGroupLine(sample, "owner_asked")],
    },
    { id: "group_today", label: "Group (today, unchanged)", texts: renderGroupFirstTexts(sample) },
  ];
}
