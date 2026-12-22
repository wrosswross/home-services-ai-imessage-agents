// Marks the group text Village opens between a homepage lead and the founder (poll
// picks 4 and 5). ConversationMode has no founder mode, and adding one is a
// schema change applied by hand in production, so the group is a house-tenant
// customer_group carrying this collectedFacts flag instead.

import { loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

/** collectedFacts key on the founder group conversation. */
export const FOUNDER_GROUP_FACT_KEY = "__founder_group";

/**
 * True for a founder group. Village posts the intro there and never speaks
 * again: the room belongs to the founder and the lead, and an agent reply, a
 * first-session script or a lead alert would talk over the founder.
 */
export async function isFounderGroupConversation(ctx: {
  conversationId: string;
  mode: string;
  tenantId: string;
}): Promise<boolean> {
  // Provider groups are created under the provider's tenant, so only a
  // house-tenant group can be a founder group. That keeps the extra read off
  // every provider's customer_group turn.
  if (ctx.mode !== "customer_group" || ctx.tenantId !== VILLAGE_HOUSE_TENANT_ID) {
    return false;
  }
  const facts = await loadCollectedFacts(ctx.conversationId);
  return facts[FOUNDER_GROUP_FACT_KEY] === true;
}
