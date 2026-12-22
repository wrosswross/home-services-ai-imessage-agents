// After an owner's second invoice paid outside Stripe, Vinny
// suggests card payments once, in one line, with the setup link. Not again
// for 30 days. The last nudge is stored on comms.provider_preferences.

import { Prisma } from "@prisma/client";

import { villageAppBase } from "@/lib/documents/document-delivery";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getPaymentNote } from "@/lib/village/records-client";

export const CARD_NUDGE_QUIET_MS = 30 * 24 * 60 * 60 * 1000;
export const CARD_NUDGE_AFTER_PAID = 2;

export const cardSetupUrl = () => `${villageAppBase()}/stripe-connect`;

/** The one line to add to a payment result, or null when no nudge is due. */
export async function cardPaymentsNudge(tenantId: string, now: Date = new Date()): Promise<string | null> {
  try {
    const note = await getPaymentNote(tenantId);
    if (!note.ok || note.cardPaymentsReady) return null;

    const [paid] = await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS n FROM public.invoices
      WHERE provider_profile_id = ${tenantId}::uuid
        AND status = 'paid' AND COALESCE(payment_source::text, 'unknown') <> 'stripe'`);
    if (Number(paid?.n ?? 0) < CARD_NUDGE_AFTER_PAID) return null;

    const prefs = await prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: { toolPolicy: true },
    });
    const last = (prefs?.toolPolicy as Record<string, unknown> | null)?.cardNudgeAt;
    if (typeof last === "string" && now.getTime() - Date.parse(last) < CARD_NUDGE_QUIET_MS) return null;

    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.provider_preferences (id, tenant_id, tool_policy, updated_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, jsonb_build_object('cardNudgeAt', ${now.toISOString()}::text), now())
      ON CONFLICT (tenant_id) DO UPDATE
        SET tool_policy = COALESCE(comms.provider_preferences.tool_policy, '{}'::jsonb)
                          || jsonb_build_object('cardNudgeAt', ${now.toISOString()}::text),
            updated_at = now()`);
    return (
      `After confirming, add one line suggesting card payments so customers can pay from the link, with this setup link: ${cardSetupUrl()} ` +
      "(e.g. \"Want customers to pay by card from the link next time? Takes a few minutes: <link>\"). Say it once; don't push."
    );
  } catch (err) {
    logger.warn("card_nudge.failed", { tenantId, err: String(err) });
    return null;
  }
}
