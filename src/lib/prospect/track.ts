// Funnel events for a cold provider, before they have an account.
// Keyed to the conversation (no phone number in PostHog). Village aliases this
// id to the new user when they finish /join, so the funnel carries through to
// their first real quote.

import { trackServerEvent } from "@/lib/posthog/track";

export function prospectDistinctId(conversationId: string): string {
  return `prospect:${conversationId}`;
}

export async function trackProspectEvent(
  conversationId: string | null | undefined,
  event: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  if (!conversationId) return;
  await trackServerEvent({
    distinctId: prospectDistinctId(conversationId),
    event,
    properties: { ...properties, conversation_id: conversationId },
  });
}
