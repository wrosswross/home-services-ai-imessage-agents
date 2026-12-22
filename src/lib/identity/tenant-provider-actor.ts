import { prisma } from "@/lib/prisma";

export type TenantProviderActor = {
  id: string;
  phoneE164: string | null;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  createdAt: Date;
};

const TENANT_PROVIDER_ACTOR_SELECT = {
  id: true,
  phoneE164: true,
  email: true,
  firstName: true,
  lastName: true,
  createdAt: true,
} as const;

/**
 * Oldest tenant-scoped provider actor, then lowest id.
 * Matches needs-you / group / email producers so mark-read repair and later
 * writes attach the same actor.
 */
export function chooseTenantProviderActor<
  T extends { id: string; createdAt: Date },
>(actors: readonly T[]): T | null {
  if (actors.length === 0) return null;
  return [...actors].sort((a, b) => {
    const created = a.createdAt.getTime() - b.createdAt.getTime();
    if (created !== 0) return created;
    return a.id.localeCompare(b.id);
  })[0] ?? null;
}

/** Load the canonical provider actor for one tenant. Never crosses tenants. */
export async function findTenantProviderActor(
  tenantId: string,
): Promise<TenantProviderActor | null> {
  return prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: TENANT_PROVIDER_ACTOR_SELECT,
  });
}
