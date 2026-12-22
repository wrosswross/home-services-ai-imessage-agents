// Revokes a crew member's comms identity when the Village app deactivates them
// or clears/changes their phone. Triggered by `comms/crew.revoked`.
//
// Sets `comms.crew_members.revokedAt` for the tenant + phone/actor so the
// inbound resolver no longer classifies that sender as crew_dm. Idempotent:
// re-running for an already-revoked row is a no-op.

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

// Payload emitted by the Village app. Loosely typed because the comms Inngest
// client carries no shared schema (events cross the app boundary).
interface CrewRevokedEvent {
  // public.provider_profiles.id: the tenant this crew member worked for.
  providerProfileId: string;
  // The crew member's phone in E.164 (e.g. +15551234567).
  phoneE164: string;
}

export const provisionCrewRevoke = inngest.createFunction(
  { id: "provision-crew-revoke", retries: 3 },
  { event: "comms/crew.revoked" },
  async ({ event, step }) => {
    const data = event.data as CrewRevokedEvent;
    const providerProfileId = data.providerProfileId;
    const phone = (data.phoneE164 ?? "").trim();

    if (!providerProfileId || !phone) {
      logger.warn("provision_crew_revoke.skipped_missing_data", {
        providerProfileId,
        hasPhone: Boolean(phone),
      });
      return { status: "skipped", reason: "missing_data" };
    }

    const result = await step.run("revoke-crew-member", async () => {
      const actor = await prisma.actor.findUnique({
        where: { phoneE164: phone },
        select: { id: true },
      });

      if (!actor) {
        return { status: "noop_no_actor" as const, actorId: null };
      }

      const existing = await prisma.crewMember.findUnique({
        where: {
          tenantId_actorId: { tenantId: providerProfileId, actorId: actor.id },
        },
        select: { id: true, revokedAt: true },
      });

      if (!existing) {
        return { status: "noop_no_membership" as const, actorId: actor.id };
      }

      if (existing.revokedAt) {
        return { status: "already_revoked" as const, actorId: actor.id };
      }

      await prisma.crewMember.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });

      return { status: "revoked" as const, actorId: actor.id };
    });

    logger.info("provision_crew_revoke.complete", {
      providerProfileId,
      phone,
      ...result,
    });

    return result;
  },
);
