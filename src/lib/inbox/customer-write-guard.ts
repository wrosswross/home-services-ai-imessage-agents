// Block provider tools from writing to customer A when a different customer
// is live in a group and the provider's message did not name the target.

import { firstNameOf, mentionsName } from "@/lib/inbox/confirmation-guard";
import type { InFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";

export type CustomerWriteScopeInput = {
  providerMessage: string;
  targetDisplayName: string;
  inFlight: {
    customerFirstName: string | null;
    customerDisplayName: string;
    conversationId: string;
  } | null;
};

export type CustomerWriteScope =
  | { allowed: true }
  | { allowed: false; question: string };

export function checkCustomerWriteScope(
  input: CustomerWriteScopeInput,
): CustomerWriteScope {
  if (!input.inFlight) return { allowed: true };

  const targetFirst = firstNameOf(input.targetDisplayName) ?? input.targetDisplayName.trim();
  const inFlightFirst =
    input.inFlight.customerFirstName?.trim() ||
    firstNameOf(input.inFlight.customerDisplayName);

  const inFlightIsTarget =
    Boolean(
      inFlightFirst &&
        targetFirst &&
        inFlightFirst.toLowerCase() === targetFirst.toLowerCase(),
    ) ||
    input.inFlight.customerDisplayName.trim().toLowerCase() ===
      input.targetDisplayName.trim().toLowerCase();

  if (inFlightIsTarget) return { allowed: true };

  if (
    mentionsName(input.providerMessage, targetFirst) ||
    mentionsName(input.providerMessage, input.targetDisplayName)
  ) {
    return { allowed: true };
  }

  const inFlightLabel = inFlightFirst || input.inFlight.customerDisplayName;
  return {
    allowed: false,
    question: `You have ${input.inFlight.customerDisplayName} live in a group right now. Did you mean ${targetFirst} or ${inFlightLabel}?`,
  };
}

export function inFlightForWriteGuard(
  inFlight: InFlightCustomerGroup | null,
): CustomerWriteScopeInput["inFlight"] {
  if (!inFlight) return null;
  return {
    customerFirstName: inFlight.customerFirstName,
    customerDisplayName: inFlight.customerDisplayName,
    conversationId: inFlight.conversationId,
  };
}
