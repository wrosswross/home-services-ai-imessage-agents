import "server-only";

import type { MetaConnectionEventKind, Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";

/**
 * One line in the owner's audit trail (meta_connection_events): link sent,
 * opened, connected, check failed, test lead, form switched, disconnected.
 * Best-effort: a failed write is logged and never breaks the step it records.
 */
export async function recordMetaConnectionEvent(args: {
  providerProfileId: string;
  connectionId?: string | null;
  kind: MetaConnectionEventKind;
  actorName?: string | null;
  detail?: Prisma.InputJsonValue;
}): Promise<void> {
  try {
    await prisma.metaConnectionEvent.create({
      data: {
        providerProfileId: args.providerProfileId,
        connectionId: args.connectionId ?? null,
        kind: args.kind,
        actorName: args.actorName ? args.actorName.slice(0, 200) : null,
        ...(args.detail !== undefined ? { detail: args.detail } : {}),
      },
      select: { id: true },
    });
  } catch (err) {
    console.error("[meta-connect] could not record event", {
      kind: args.kind,
      err: String(err).slice(0, 200),
    });
  }
}
