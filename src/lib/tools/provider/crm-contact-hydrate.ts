import type { CustomerRecord } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";

export function formatCrmAddress(c: CustomerRecord): string | null {
  const line1 = c.addressLine1?.trim() || null;
  const locality = [c.city, c.state].filter(Boolean).join(", ");
  const withZip = [locality, c.zip].filter(Boolean).join(" ").trim();
  const parts = [line1, withZip || null].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

export function displayCrmName(c: CustomerRecord): string {
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || "Unknown";
}

export type CrmContactHydrateInput = {
  tenantId: string;
  customerName: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  /** Document label for the ambiguous-match message (e.g. "invoice", "quote"). */
  documentLabel: string;
};

export type CrmContactHydrateOk = {
  status: "ok";
  customerId: string | null;
  customerProfileId: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  hasReachableChannel: boolean;
  crmMatched: boolean;
};

export type CrmContactHydrateResult =
  | { status: "ambiguous"; message: string }
  | CrmContactHydrateOk;

/**
 * Shared CRM name-match hydration for draft/create quote & invoice tools.
 * On a single CRM match: fill contact fields + customer_id; optionally resolve
 * an existing customer_profile_id by email/phone (never mints shadow users).
 */
export async function hydrateCrmContact(
  input: CrmContactHydrateInput,
): Promise<CrmContactHydrateResult> {
  const crmMatches = await providerData.lookupCustomerFromCrm(input.tenantId, {
    name: input.customerName,
  });

  if (crmMatches.length > 1) {
    const names = crmMatches.map((c) => displayCrmName(c)).join(", ");
    return {
      status: "ambiguous",
      message:
        `I found more than one CRM customer matching "${input.customerName}" (${names}). ` +
        `Which one is this ${input.documentLabel} for?`,
    };
  }

  const crm = crmMatches.length === 1 ? crmMatches[0]! : null;

  // Same person may live on bookings / users without a CRM row. One resolver:
  // if CRM missed, take a unique operational lookup hit so send can deliver.
  let ops: CustomerRecord | null = null;
  if (!crm) {
    const opsMatches = await providerData.lookupCustomer(input.tenantId, {
      name: input.customerName,
    });
    if (opsMatches.length > 1) {
      const names = opsMatches.map((c) => displayCrmName(c)).join(", ");
      return {
        status: "ambiguous",
        message:
          `I found more than one customer matching "${input.customerName}" (${names}). ` +
          `Which one is this ${input.documentLabel} for?`,
      };
    }
    ops = opsMatches.length === 1 ? opsMatches[0]! : null;
  }

  const resolved = crm ?? ops;
  const customerId = crm?.crmCustomerId ?? ops?.crmCustomerId ?? null;
  const customerEmail = input.customerEmail ?? resolved?.email ?? null;
  const customerPhone = input.customerPhone ?? resolved?.phone ?? null;
  const customerAddress =
    input.customerAddress ?? (resolved ? formatCrmAddress(resolved) : null) ?? null;

  const hasReachableChannel = Boolean(
    (customerEmail && customerEmail.trim()) || (customerPhone && customerPhone.trim()),
  );

  // Cheap existing-profile lookup only - never create shadow users (Village's
  // resolveCustomerProfileId can mint; we stay read-only here).
  const customerProfileId = await providerData.findExistingCustomerProfileId({
    email: customerEmail,
    phone: customerPhone,
  });

  return {
    status: "ok",
    customerId,
    customerProfileId,
    customerEmail,
    customerPhone,
    customerAddress,
    hasReachableChannel,
    crmMatched: Boolean(crm),
  };
}

/** Draft-tool copy when the saved doc has no email/phone for Approve & Send. */
export function needsContactLines(opts: {
  crmMatched: boolean;
  hasReachableChannel: boolean;
}): string[] {
  if (opts.hasReachableChannel) {
    return ["The provider can review, edit, and send it from the Inbox."];
  }
  if (opts.crmMatched) {
    return [
      "Needs contact: this CRM match has no email or phone. " +
        "If you can reach them (group thread or a phone from lookup), ask the customer " +
        "which email should get the receipt. Then call update_customer_contact before Approve & Send.",
    ];
  }
  return [
    "Needs contact: no email or phone on this draft. " +
      "lookup_customer for the person already in this thread or on the book. " +
      "Do not invent a last name. If they have a phone, relay_to_customer and ask " +
      "which email should get the receipt. Then update_customer_contact and send.",
  ];
}

/** Appended to send failures when the draft has no reachable channel. */
export function missingContactSendHint(reason: string): string {
  if (!/no customer email or phone/i.test(reason)) return reason;
  const extra =
    "If you know the customer from this thread or the book and they have a phone, " +
    "text them with relay_to_customer and ask which email should get the receipt. " +
    "Do not invent a last name. Once they reply, update_customer_contact and send again.";
  return `${reason.trim()} ${extra}`;
}
