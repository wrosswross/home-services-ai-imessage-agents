import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import { prisma } from "@/lib/prisma";

type ResolveProviderThreadInput = {
  tenantId: string;
  providerActorId: string;
};

/**
 * Resolve the provider's active provider_dm conversation for delegate turns.
 */
export async function resolveProviderThread(
  input: ResolveProviderThreadInput,
): Promise<string | null> {
  const providerActor = await prisma.actor.findFirst({
    where: { id: input.providerActorId, tenantId: input.tenantId, kind: "provider" },
    select: { id: true, phoneE164: true },
  });

  if (!providerActor) return null;

  try {
    return await ensureProviderThread({
      tenantId: input.tenantId,
      providerActorId: providerActor.id,
      providerPhoneE164: providerActor.phoneE164,
    });
  } catch {
    return null;
  }
}
