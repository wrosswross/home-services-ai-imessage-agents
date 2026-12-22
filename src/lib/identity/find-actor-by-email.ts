// Case-insensitive Actor lookup by email. Inbound always uses normalizeEmail();
// legacy rows may still store mixed-case addresses. Prefer exact match, then
// insensitive fallback, and heal mixed-case rows in place (no actor merge).

import type { ActorKind } from "@prisma/client";
import { Prisma } from "@prisma/client";

import { normalizeEmail } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type ActorEmailRow = {
  id: string;
  kind: ActorKind;
  tenantId: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
};

const ACTOR_EMAIL_SELECT = {
  id: true,
  kind: true,
  tenantId: true,
  firstName: true,
  lastName: true,
  email: true,
} as const;

/**
 * Find an Actor by email. Accepts raw or already-normalized input.
 * Heals mixed-case stored emails to the normalized form when safe.
 */
export async function findActorByEmail(
  email: string,
): Promise<ActorEmailRow | null> {
  let normalized: string;
  try {
    normalized = normalizeEmail(email);
  } catch {
    return null;
  }

  const exact = await prisma.actor.findUnique({
    where: { email: normalized },
    select: ACTOR_EMAIL_SELECT,
  });
  if (exact) return exact;

  const insensitive = await prisma.actor.findFirst({
    where: { email: { equals: normalized, mode: "insensitive" } },
    select: ACTOR_EMAIL_SELECT,
  });
  if (!insensitive) return null;

  // Heal mixed-case storage so the next lookup hits the unique index.
  if (insensitive.email !== normalized) {
    try {
      await prisma.actor.update({
        where: { id: insensitive.id },
        data: { email: normalized },
      });
      return { ...insensitive, email: normalized };
    } catch (err) {
      // Unique conflict: another row already owns the normalized email.
      // Prefer the normalized row for routing; leave the mixed-case row alone.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        logger.warn("identity.email_heal_conflict", {
          actorId: insensitive.id,
          normalized,
        });
        const winner = await prisma.actor.findUnique({
          where: { email: normalized },
          select: ACTOR_EMAIL_SELECT,
        });
        if (winner) return winner;
      } else {
        logger.warn("identity.email_heal_failed", {
          actorId: insensitive.id,
          reason: err instanceof Error ? err.message : "unknown",
        });
      }
    }
  }

  return insensitive;
}
