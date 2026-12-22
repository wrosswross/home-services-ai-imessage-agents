import { updateFocusFromActiveCustomer } from "@/lib/inbox/conversation-customer-focus";
import { loadProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import type { SupportedLanguage } from "@/lib/locale/types";

function normalize(name: string): string {
  return name.trim().toLowerCase();
}

/** True when two name strings refer to the same person (e.g. "Bill Carter" vs "Walter Carter"). */
export function isSameCustomerName(a: string, b: string): boolean {
  const left = normalize(a);
  const right = normalize(b);
  if (left === right) return true;

  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  return longer === shorter || longer.startsWith(`${shorter} `);
}

/**
 * After finishing work for a non-Needs-You customer, reset focus to the open
 * Needs You thread and return a hint for the provider-facing reply.
 */
export async function finishSideCustomerTask(
  providerConversationId: string,
  tenantId: string,
  completedCustomerActorId: string,
  completedCustomerName: string,
): Promise<string | null> {
  const active = await loadProviderActiveCustomerContext(providerConversationId, tenantId);
  if (!active) return null;
  if (active.customerActorId === completedCustomerActorId) return null;
  if (isSameCustomerName(completedCustomerName, active.contactDisplayName)) return null;

  await updateFocusFromActiveCustomer(
    providerConversationId,
    active.customerActorId,
    active.contactDisplayName,
  );

  const language = await loadProviderPreferredLanguage(tenantId, providerConversationId);
  return buildReturnToActiveHint(active.contactDisplayName, active.summary, language);
}

export async function finishSideCustomerTaskByName(
  providerConversationId: string,
  tenantId: string,
  completedCustomerName: string,
): Promise<string | null> {
  const active = await loadProviderActiveCustomerContext(providerConversationId, tenantId);
  if (!active) return null;
  if (isSameCustomerName(completedCustomerName, active.contactDisplayName)) return null;

  await updateFocusFromActiveCustomer(
    providerConversationId,
    active.customerActorId,
    active.contactDisplayName,
  );

  const language = await loadProviderPreferredLanguage(tenantId, providerConversationId);
  return buildReturnToActiveHint(active.contactDisplayName, active.summary, language);
}

export function buildReturnToActiveHint(
  activeContactDisplayName: string,
  activeSummary: string | null,
  providerLanguage: SupportedLanguage = "en",
): string {
  const summaryBit = activeSummary ? ` — ${activeSummary}` : "";
  return localizeProviderCopy("return_to_active_hint", providerLanguage, {
    name: activeContactDisplayName,
    summary: summaryBit,
  });
}
