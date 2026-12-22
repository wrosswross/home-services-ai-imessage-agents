// Provisions a crew member's comms identity when the Village app assigns or
// dispatches them to a job. Triggered by the records side emitting
// `comms/crew.dispatched`.
//
// WHY THIS EXISTS:
// The inbound resolver classifies a text by looking up the sender's phone →
// Actor → comms CrewMember row. Before this function, the only path that ever
// created those rows was the group-chat setup wizard (team_group). A 1:1
// dispatch sent straight through Blooio created nothing in comms, so when the
// crew member replied, the resolver saw an unknown sender on the provider's
// primary number and created a *homeowner*; the reply landed in the Customers
// inbox and ran the homeowner concierge agent instead of showing in the Crew
// tab. This function registers the crew member up front so their replies
// classify as crew_dm.
//
// Idempotent: re-running for the same phone/tenant only ensures the rows exist.

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

// Payload emitted by the Village app. Loosely typed because the comms Inngest
// client carries no shared schema (events cross the app boundary).
interface CrewDispatchedEvent {
  // public.provider_profiles.id: the tenant this crew member works for.
  providerProfileId: string;
  // The crew member's phone in E.164 (e.g. +15551234567).
  phoneE164: string;
  firstName?: string | null;
  lastName?: string | null;
}

export const provisionCrewMember = inngest.createFunction(
  { id: "provision-crew-member", retries: 3 },
  { event: "comms/crew.dispatched" },
  async ({ event, step }) => {
    const data = event.data as CrewDispatchedEvent;
    const providerProfileId = data.providerProfileId;
    const phone = (data.phoneE164 ?? "").trim();
    const firstName = data.firstName?.trim() || null;
    const lastName = data.lastName?.trim() || null;

    if (!providerProfileId || !phone) {
      logger.warn("provision_crew.skipped_missing_data", {
        providerProfileId,
        hasPhone: Boolean(phone),
      });
      return { status: "skipped", reason: "missing_data" };
    }

    // ── Step 1: Ensure a crew Actor + CrewMember row ────────────────────────
    const result = await step.run("ensure-crew-actor", async () => {
      let actor = await prisma.actor.findUnique({
        where: { phoneE164: phone },
        select: {
          id: true,
          kind: true,
          tenantId: true,
          firstName: true,
          lastName: true,
        },
      });

      // Never demote a provider: their phone is registered as the business
      // owner, and the resolver's provider check would (correctly) win anyway.
      if (actor?.kind === "provider") {
        return { status: "skipped_provider" as const, actorId: actor.id };
      }

      if (!actor) {
        actor = await prisma.actor.create({
          data: {
            kind: "crew",
            phoneE164: phone,
            tenantId: providerProfileId,
            firstName,
            lastName,
            intakeVersion: 1,
          },
          select: {
            id: true,
            kind: true,
            tenantId: true,
            firstName: true,
            lastName: true,
          },
        });
      } else {
        // Existing actor (e.g. a homeowner created by a pre-registration reply).
        // Backfill tenant + names without clobbering data already present. We
        // intentionally leave `kind` alone: the resolver classifies crew via the
        // CrewMember row, not actor.kind, so an existing homeowner-kind actor
        // with a crew membership still resolves to crew_dm.
        const patch: {
          tenantId?: string;
          firstName?: string;
          lastName?: string;
        } = {};
        if (!actor.tenantId) patch.tenantId = providerProfileId;
        if (!actor.firstName && firstName) patch.firstName = firstName;
        if (!actor.lastName && lastName) patch.lastName = lastName;
        if (Object.keys(patch).length > 0) {
          await prisma.actor.update({ where: { id: actor.id }, data: patch });
        }
      }

      // Ensure the CrewMember row for this tenant (unique on tenantId+actorId).
      const existing = await prisma.crewMember.findUnique({
        where: {
          tenantId_actorId: { tenantId: providerProfileId, actorId: actor.id },
        },
        select: { id: true, revokedAt: true },
      });

      if (!existing) {
        await prisma.crewMember.create({
          data: {
            actorId: actor.id,
            tenantId: providerProfileId,
            role: "crew",
            scopes: [],
          },
        });
      } else if (existing.revokedAt) {
        // Re-dispatching a previously removed crew member reactivates them.
        await prisma.crewMember.update({
          where: { id: existing.id },
          data: { revokedAt: null },
        });
      }

      return { status: "ensured" as const, actorId: actor.id };
    });

    if (result.status === "skipped_provider") {
      logger.info("provision_crew.skipped_provider", {
        providerProfileId,
        actorId: result.actorId,
      });
      return { status: "skipped", reason: "provider_phone" };
    }

    // ── Step 2: Heal any DM that was misclassified as homeowner ─────────────
    // If the crew member replied *before* being registered, the resolver created
    // a homeowner_dm conversation for them under this tenant. Now that we know
    // they are crew, flip those DMs to crew_dm (and the participant role to
    // crew) so the existing history surfaces in the Crew tab rather than
    // Customers. Group modes are excluded by the homeowner_dm filter; we only
    // touch SMS DMs that belong to this tenant and include this actor.
    const healed = await step.run("heal-misclassified-dms", async () => {
      const convs = await prisma.conversation.findMany({
        where: {
          tenantId: providerProfileId,
          mode: "homeowner_dm",
          primaryChannel: "sms",
          participants: { some: { actorId: result.actorId, removedAt: null } },
        },
        select: { id: true },
      });

      for (const c of convs) {
        await prisma.conversation.update({
          where: { id: c.id },
          data: { mode: "crew_dm" },
        });
        await prisma.conversationParticipant.updateMany({
          where: {
            conversationId: c.id,
            actorId: result.actorId,
            removedAt: null,
          },
          data: { role: "crew" },
        });
      }

      return convs.length;
    });

    logger.info("provision_crew.complete", {
      providerProfileId,
      actorId: result.actorId,
      healedConversations: healed,
    });

    return {
      status: "provisioned",
      actorId: result.actorId,
      healedConversations: healed,
    };
  },
);
