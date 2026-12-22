import "server-only";

import { prisma } from "@/records/lib/prisma";
import type { RoutableConnection } from "@/records/lib/meta/route-leadgen";

/** The Page's connection row (unique pageId), with only what routing reads. */
export async function findPageConnection(pageId: string): Promise<RoutableConnection | null> {
  return prisma.metaPageConnection.findUnique({
    where: { pageId },
    select: {
      id: true,
      providerProfileId: true,
      status: true,
      tokenCiphertext: true,
      textingMode: true,
    },
  });
}

/**
 * Notes why a connection's lead could not be delivered (the owner's health
 * check reads lastError). Best-effort: never throws.
 */
export async function markPageConnectionError(connectionId: string, reason: string): Promise<void> {
  try {
    await prisma.metaPageConnection.update({
      where: { id: connectionId },
      data: { lastError: reason.slice(0, 500) },
      select: { id: true },
    });
  } catch (err) {
    console.error("[meta-leadgen] could not record connection error", {
      connectionId,
      err: String(err).slice(0, 200),
    });
  }
}
