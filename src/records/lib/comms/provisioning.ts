import "server-only";

import { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";

/**
 * Whether the provider's comms tenant has an active AgentMail inbox.
 * Provisioning writes a row to comms.channel_endpoints (owned by the messaging side).
 */
export async function hasActiveEmailInbox(providerProfileId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ exists: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1
      FROM comms.channel_endpoints ce
      WHERE ce.tenant_id = ${providerProfileId}::uuid
        AND ce.channel = 'email'
        AND ce.active = true
    ) AS exists
  `);

  return rows[0]?.exists === true;
}
