import "server-only";

import { inngest } from "@/records/inngest/client";
import { hasActiveEmailInbox } from "@/records/lib/comms/provisioning";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";

export interface EmitProviderOnboardedParams {
  providerProfileId: string;
  /** The provider's permanent handle; also the AgentMail inbox username. */
  slug: string;
  businessName: string;
  /** public.users.id of the owner, so comms can set Actor.linkedUserId. */
  ownerUserId: string;
  ownerFirstName: string;
  ownerLastName: string;
  ownerEmail: string;
  /** Raw phone; normalized to comms-parity E.164 here (or null when absent). */
  ownerPhone: string | null;
}

/**
 * Emits `comms/provider.onboarded` at most once per provider so the messaging side
 * can auto-provision the AgentMail inbox, channel endpoints, provider actor,
 * and welcome email.
 *
 * Idempotency: emission is gated on the ABSENCE of an active email inbox
 * (`hasActiveEmailInbox`), which comms writes when it finishes provisioning.
 * Re-saving the profile after provisioning therefore never re-emits. Comms is
 * itself idempotent (welcomeSentAt + endpoint upsert), so the rare double-emit
 * window (before the Inngest function has created the endpoint) is harmless.
 *
 * Fire-and-forget: a comms hiccup must never fail onboarding, so every failure
 * is logged (not thrown) and the messaging side's hourly reconcile cron backfills any
 * provider this emit fails to reach.
 *
 * @returns true when an event was actually sent.
 */
export async function emitProviderOnboardedIfNeeded(
  params: EmitProviderOnboardedParams,
): Promise<boolean> {
  if (!params.slug) return false;

  let alreadyProvisioned = false;
  try {
    alreadyProvisioned = await hasActiveEmailInbox(params.providerProfileId);
  } catch (err) {
    // If the guard read fails we still attempt the emit; a missed
    // provisioning (no inbox) is far worse than a harmless duplicate event.
    console.error("[comms] hasActiveEmailInbox check failed; emitting anyway:", {
      providerProfileId: params.providerProfileId,
      error: err,
    });
  }

  if (alreadyProvisioned) return false;

  try {
    await inngest.send({
      name: "comms/provider.onboarded",
      data: {
        providerProfileId: params.providerProfileId,
        slug: params.slug,
        businessName: params.businessName,
        ownerUserId: params.ownerUserId,
        ownerFirstName: params.ownerFirstName,
        ownerLastName: params.ownerLastName,
        ownerEmail: params.ownerEmail,
        // Strict, comms-parity normalization: this becomes the provider's comms
        // actor phone, so it must match what comms' own normalizer produces.
        ownerPhone: params.ownerPhone ? tryNormalizePhoneStrict(params.ownerPhone) : null,
      },
    });
    return true;
  } catch (err) {
    console.error(
      "[comms] Failed to emit comms/provider.onboarded; reconcile cron will backfill:",
      { providerProfileId: params.providerProfileId, error: err },
    );
    return false;
  }
}
