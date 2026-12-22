import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

import { trackServerEvent } from "./track";

/**
 * Capture an event for a provider under their Village user id, so it lands on
 * the same PostHog person as Village's own server and browser events.
 */
export async function trackProviderEvent(
  providerProfileId: string,
  event: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  try {
    const rows = await prisma.$queryRaw<Array<{ user_id: string }>>(Prisma.sql`
      SELECT user_id::text AS user_id
      FROM public.provider_profiles
      WHERE id = ${providerProfileId}::uuid
      LIMIT 1
    `);
    const userId = rows[0]?.user_id;
    if (!userId) return;
    await trackServerEvent({ distinctId: userId, event, properties, providerProfileId });
  } catch {
    // Analytics never breaks a send.
  }
}
