// One place that guarantees a tenant has its provider actor. The provider
// agent, in-app Vinny sessions, digests and needs-you all key off an actor with
// kind='provider' for the tenant, so a missing one breaks all of them.

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type ProviderOwner = {
  tenantId: string;
  ownerEmail: string;
  /** Already E.164, or null when the owner has no usable phone. */
  ownerPhone: string | null;
  ownerFirstName: string;
  ownerLastName: string;
  ownerUserId: string | null;
};

/**
 * Return the tenant's provider actor id, creating it when missing.
 *
 * A phone or email registered by a provider IS the provider. If an actor
 * already owns that phone (say they texted Village as a homeowner before
 * signing up) or that email, it is promoted in place: both columns are unique,
 * so creating a second actor would fail. Existing names and links are kept;
 * only blanks are filled.
 */
export async function ensureTenantProviderActor(
  owner: ProviderOwner,
): Promise<string> {
  const existing = await prisma.actor.findFirst({
    where: { tenantId: owner.tenantId, kind: "provider" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      linkedUserId: true,
    },
  });

  if (existing) {
    const patch: Prisma.ActorUpdateInput = {};
    if (owner.ownerEmail && existing.email !== owner.ownerEmail) {
      const emailOwner = await prisma.actor.findUnique({
        where: { email: owner.ownerEmail },
        select: { id: true },
      });
      if (!emailOwner || emailOwner.id === existing.id)
        patch.email = owner.ownerEmail;
    }
    if (!existing.firstName && owner.ownerFirstName)
      patch.firstName = owner.ownerFirstName;
    if (!existing.lastName && owner.ownerLastName)
      patch.lastName = owner.ownerLastName;
    if (!existing.linkedUserId && owner.ownerUserId)
      patch.linkedUserId = owner.ownerUserId;
    if (Object.keys(patch).length > 0) {
      await prisma.actor.update({ where: { id: existing.id }, data: patch });
    }
    return existing.id;
  }

  const [phoneOwner, emailOwner] = await Promise.all([
    owner.ownerPhone
      ? prisma.actor.findUnique({
          where: { phoneE164: owner.ownerPhone },
          select: { id: true },
        })
      : Promise.resolve(null),
    owner.ownerEmail
      ? prisma.actor.findUnique({
          where: { email: owner.ownerEmail },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  const promote = phoneOwner ?? emailOwner;

  if (promote) {
    // Only claim the email/phone when no *other* actor holds it.
    const otherHoldsEmail = emailOwner && emailOwner.id !== promote.id;
    const otherHoldsPhone = phoneOwner && phoneOwner.id !== promote.id;
    await prisma.actor.update({
      where: { id: promote.id },
      data: {
        kind: "provider",
        tenantId: owner.tenantId,
        ...(owner.ownerEmail && !otherHoldsEmail
          ? { email: owner.ownerEmail }
          : {}),
        ...(owner.ownerPhone && !otherHoldsPhone
          ? { phoneE164: owner.ownerPhone }
          : {}),
        firstName: owner.ownerFirstName || undefined,
        lastName: owner.ownerLastName || null,
        linkedUserId: owner.ownerUserId || null,
      },
    });
    logger.info("provider_actor.promoted", {
      tenantId: owner.tenantId,
      actorId: promote.id,
    });
    return promote.id;
  }

  const created = await prisma.actor.create({
    data: {
      kind: "provider",
      tenantId: owner.tenantId,
      email: owner.ownerEmail || null,
      phoneE164: owner.ownerPhone,
      firstName: owner.ownerFirstName || null,
      lastName: owner.ownerLastName || null,
      linkedUserId: owner.ownerUserId || null,
    },
    select: { id: true },
  });
  logger.info("provider_actor.created", {
    tenantId: owner.tenantId,
    actorId: created.id,
  });
  return created.id;
}

type OwnerRow = {
  owner_user_id: string;
  owner_email: string | null;
  owner_phone: string | null;
  owner_first_name: string | null;
  owner_last_name: string | null;
};

/**
 * Self-heal for callers that only have a tenant id (an in-app Vinny session,
 * for one): read the owner from the Village app's tables and ensure the actor.
 * Returns null when the tenant has no provider profile at all.
 */
export async function ensureProviderActorForTenant(
  tenantId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<OwnerRow[]>(Prisma.sql`
    SELECT u.id         AS owner_user_id,
           u.email      AS owner_email,
           u.phone      AS owner_phone,
           u.first_name AS owner_first_name,
           u.last_name  AS owner_last_name
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    WHERE pp.id = ${tenantId}::uuid
    LIMIT 1
  `);
  const row = rows[0];
  if (!row) return null;

  return ensureTenantProviderActor({
    tenantId,
    ownerEmail: row.owner_email ?? "",
    ownerPhone: row.owner_phone ? tryNormalizePhone(row.owner_phone) : null,
    ownerFirstName: row.owner_first_name ?? "",
    ownerLastName: row.owner_last_name ?? "",
    ownerUserId: row.owner_user_id,
  });
}
