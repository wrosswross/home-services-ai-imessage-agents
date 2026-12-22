import type { Ctx } from "@/lib/resolver";
import { prisma } from "@/lib/prisma";

/** Minimal Ctx for provider-side Haiku translation when no agent turn is active. */
export async function buildProviderNotifyCtx(tenantId: string): Promise<Ctx | null> {
  const [conv, actor] = await Promise.all([
    prisma.conversation.findFirst({
      where: { tenantId, mode: "provider_dm", active: true },
      orderBy: { lastInboundAt: "desc" },
      select: { id: true, primaryChannel: true },
    }),
    prisma.actor.findFirst({
      where: { tenantId, kind: "provider" },
      select: { id: true },
    }),
  ]);

  if (!conv || !actor) return null;

  return {
    conversationId: conv.id,
    mode: "provider_dm",
    channel: conv.primaryChannel,
    tenantId,
    actorId: actor.id,
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  };
}
