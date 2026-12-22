// Keeps the provider comms Actor row in sync with the owner's personal
// first/last name whenever it changes AFTER initial onboarding.
//
// WHY THIS EXISTS:
// `provision-provider-inbox.ts` only ever runs once per provider (gated on
// the absence of an active email inbox), and even then it only backfills
// firstName/lastName/linkedUserId when they are missing; it never updates
// them. Without this function, a provider who edits their name in the
// Village dashboard would see the `provider_dm` system prompt's "Owner:"
// line (and anything else that reads Actor.firstName/lastName) keep showing
// the name captured at signup forever.
//
// Idempotent: always safe to re-run; it's a plain field sync, not a
// create-once operation.

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

interface ProviderIdentityUpdatedEvent {
  providerProfileId: string;
  ownerUserId: string;
  ownerFirstName: string;
  ownerLastName: string;
  businessName: string;
}

export const syncProviderIdentity = inngest.createFunction(
  { id: "sync-provider-identity", retries: 3 },
  { event: "comms/provider.identity-updated" },
  async ({ event, step }) => {
    const data = event.data as ProviderIdentityUpdatedEvent;
    const providerProfileId = data.providerProfileId;
    const ownerFirstName = data.ownerFirstName?.trim() || null;
    const ownerLastName = data.ownerLastName?.trim() || null;
    const ownerUserId = data.ownerUserId || null;

    if (!providerProfileId) {
      logger.warn("sync_provider_identity.skipped_missing_tenant", {});
      return { status: "skipped", reason: "missing_tenant" };
    }

    const result = await step.run("sync-provider-actor", async () => {
      const providerActor = await prisma.actor.findFirst({
        where: { tenantId: providerProfileId, kind: "provider" },
        select: { id: true, firstName: true, lastName: true, linkedUserId: true },
      });

      if (!providerActor) {
        // No provider actor yet for this tenant; nothing to sync onto. The
        // onboarded/reconcile provisioning path is responsible for creating
        // it in the first place; this function only keeps an existing one
        // current.
        return { status: "skipped_no_actor" as const };
      }

      const patch: { firstName?: string; lastName?: string; linkedUserId?: string } = {};
      if (ownerFirstName && providerActor.firstName !== ownerFirstName) {
        patch.firstName = ownerFirstName;
      }
      if (ownerLastName && providerActor.lastName !== ownerLastName) {
        patch.lastName = ownerLastName;
      }
      if (ownerUserId && !providerActor.linkedUserId) {
        patch.linkedUserId = ownerUserId;
      }

      if (Object.keys(patch).length === 0) {
        return { status: "unchanged" as const, actorId: providerActor.id };
      }

      await prisma.actor.update({ where: { id: providerActor.id }, data: patch });
      return { status: "updated" as const, actorId: providerActor.id, patch };
    });

    logger.info("sync_provider_identity.complete", {
      providerProfileId,
      ...result,
    });

    return result;
  },
);
