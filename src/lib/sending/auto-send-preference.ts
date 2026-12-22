// Ask once, then remember. The first time an owner makes an
// invoice or quote without saying to send it, Vinny asks one question ("Want
// me to send invoices to customers as soon as I make them?"). The answer is
// saved to provider_preferences.tool_policy.autoSendDocuments and applied from
// then on. comms owns provider_preferences.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export const AUTO_SEND_QUESTION = "Want me to send invoices to customers as soon as I make them?";

/** true / false once the owner answered; null before the question was asked. */
export async function readAutoSendDocuments(tenantId: string): Promise<boolean | null> {
  const row = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { toolPolicy: true },
  });
  const value = (row?.toolPolicy as Record<string, unknown> | null)?.autoSendDocuments;
  return typeof value === "boolean" ? value : null;
}

export async function saveAutoSendDocuments(tenantId: string, value: boolean): Promise<void> {
  // jsonb merge in one statement: the rest of tool_policy (disabled
  // capabilities) is never read-modify-written from here.
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO comms.provider_preferences (id, tenant_id, tool_policy, updated_at)
    VALUES (gen_random_uuid(), ${tenantId}::uuid, jsonb_build_object('autoSendDocuments', ${value}::boolean), now())
    ON CONFLICT (tenant_id) DO UPDATE
      SET tool_policy = COALESCE(comms.provider_preferences.tool_policy, '{}'::jsonb)
                        || jsonb_build_object('autoSendDocuments', ${value}::boolean),
          updated_at = now()`);
}
