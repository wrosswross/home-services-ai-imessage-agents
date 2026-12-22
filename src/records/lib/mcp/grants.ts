import { prisma } from "@/records/lib/prisma";

const LAST_USED_THROTTLE_MS = 60 * 60 * 1000;

export async function upsertGrantFromToken(input: {
  providerProfileId: string;
  stytchUserId: string;
  clientId: string | null;
  scopes: string[];
  clientName?: string | null;
}) {
  if (!input.clientId) {
    return prisma.mcpGrantAudit.findFirst({
      where: {
        providerProfileId: input.providerProfileId,
        stytchUserId: input.stytchUserId,
        revokedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  const existing = await prisma.mcpGrantAudit.findFirst({
    where: {
      providerProfileId: input.providerProfileId,
      stytchUserId: input.stytchUserId,
      clientId: input.clientId,
      revokedAt: null,
    },
  });

  if (existing) {
    return prisma.mcpGrantAudit.update({
      where: { id: existing.id },
      data: {
        scopes: input.scopes,
        ...(input.clientName ? { clientName: input.clientName } : {}),
      },
    });
  }

  return prisma.mcpGrantAudit.create({
    data: {
      providerProfileId: input.providerProfileId,
      stytchUserId: input.stytchUserId,
      clientId: input.clientId,
      clientName: input.clientName ?? null,
      scopes: input.scopes,
    },
  });
}

export async function touchGrantLastUsed(grantId: string): Promise<void> {
  const grant = await prisma.mcpGrantAudit.findUnique({
    where: { id: grantId },
    select: { lastUsedAt: true },
  });
  if (!grant) return;
  const now = Date.now();
  if (grant.lastUsedAt && now - grant.lastUsedAt.getTime() < LAST_USED_THROTTLE_MS) {
    return;
  }
  await prisma.mcpGrantAudit.update({
    where: { id: grantId },
    data: { lastUsedAt: new Date() },
  });
}

export async function markGrantRevoked(input: {
  providerProfileId: string;
  stytchUserId: string;
  clientId: string;
}): Promise<void> {
  await prisma.mcpGrantAudit.updateMany({
    where: {
      providerProfileId: input.providerProfileId,
      stytchUserId: input.stytchUserId,
      clientId: input.clientId,
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
}

export async function listGrantsForProvider(providerProfileId: string) {
  return prisma.mcpGrantAudit.findMany({
    where: { providerProfileId, revokedAt: null },
    orderBy: [{ lastUsedAt: "desc" }, { createdAt: "desc" }],
  });
}
