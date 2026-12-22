import { prisma } from "@/records/lib/prisma";
import type { Prisma } from "@/records/db/client";

type Extra = Record<string, unknown>;

/** Logs an unexpected error with its context. Swap in an error tracker here if you use one. */
export function captureException(error: unknown, context?: Extra): void {
  console.error("[observability] captureException", context ? JSON.stringify(context) : "", error);
}

export function writeAuditLog(action: string, actorUserId: string | null, detail?: Extra): void {
  const { targetType, targetId, ipAddress, ...metadata } = detail ?? {};

  void prisma.auditLog
    .create({
      data: {
        action,
        actorUserId: actorUserId ?? null,
        targetType: typeof targetType === "string" ? targetType : null,
        targetId: typeof targetId === "string" ? targetId : null,
        ipAddress: typeof ipAddress === "string" ? ipAddress : null,
        metadata:
          Object.keys(metadata).length > 0 ? (metadata as Prisma.InputJsonValue) : undefined,
      },
    })
    .catch((err: unknown) => {
      captureException(err, { context: "writeAuditLog", action, actorUserId });
    });
}
