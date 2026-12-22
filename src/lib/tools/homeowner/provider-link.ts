// Shared resolution of "which provider is this homeowner talking to" for
// homeowner-facing tools. On a linked DM thread the conversation stores
// linked_provider_profile_id; in a customer group (and on a provider's primary
// line) the conversation tenant IS the provider, so we fall back to ctx
// tenantId. Tenant identity is NEVER taken from model input.

import { Prisma } from "@prisma/client";

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

const NULL_UUID = "00000000-0000-0000-0000-000000000000";

export async function loadLinkedProviderProfileId(
  conversationId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<
    Array<{ linked_provider_profile_id: string | null }>
  >(Prisma.sql`
    SELECT linked_provider_profile_id
    FROM comms.conversations
    WHERE id = ${conversationId}::uuid
    LIMIT 1
  `);
  return rows[0]?.linked_provider_profile_id ?? null;
}

/**
 * Provider for homeowner/customer-thread tools: prefer the conversation link
 * column; otherwise use the conversation tenant when it is a real provider.
 * Never fall back to the house tenant; that would point a customer at Village.
 */
export async function resolveCustomerThreadProvider(
  ctx: Ctx,
): Promise<string | null> {
  const linkedId = await loadLinkedProviderProfileId(ctx.conversationId);
  if (linkedId) return linkedId;
  if (ctx.tenantId !== VILLAGE_HOUSE_TENANT_ID) return ctx.tenantId;
  return null;
}

export function resolveProviderProfileId(
  inputId: string | undefined,
  tenantId: string,
  linkedProviderProfileId: string | null,
): string {
  if (linkedProviderProfileId) return linkedProviderProfileId;
  if (inputId && inputId !== NULL_UUID) return inputId;
  return tenantId;
}
