// Canonical Blooio conversation SID for SMS DMs.
//
// Inbound webhooks key DM conversations as "<senderPhone>_<villageNumber>"
// (Blooio provides no native conversation id). Outbound-initiated threads
// (needs-you notifies, crew dispatch) MUST use the same key so the reply
// resolves into the same conversation; a synthetic or bare-phone SID splits
// the thread on the first reply.

/** SID for a 1:1 SMS conversation between a counterparty and a Village number. */
export function dmConversationSid(
  counterpartyPhoneE164: string,
  villagePhoneE164: string,
): string {
  return `${counterpartyPhoneE164}_${villagePhoneE164}`;
}

/** SID for a Blooio group chat. */
export function groupConversationSid(groupId: string): string {
  return `group:${groupId}`;
}

/** Local-only SID for a customer_group that exists in comms but has no Blooio room yet. */
export function pendingCustomerGroupSid(
  tenantId: string,
  customerPhoneE164: string,
): string {
  return `pending-customer-group:${tenantId}:${customerPhoneE164}`;
}

export function isPendingCustomerGroupSid(sid: string | null | undefined): boolean {
  return Boolean(sid?.startsWith("pending-customer-group:"));
}

/** True for legacy synthetic provider-thread SIDs ("provider-dm:<tenant>:<actor>"). */
export function isSyntheticProviderSid(sid: string | null): boolean {
  return sid !== null && sid.startsWith("provider-dm:");
}
