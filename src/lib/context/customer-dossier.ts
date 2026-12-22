// Pre-computed customer dossier.
// Materialized briefing text refreshed by Inngest; buildAgentBriefing reads
// this first and fails soft to live assembly when missing/stale.

import { createHash } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

/** Dossiers older than this are treated as stale on read. */
export const DOSSIER_STALE_MS = 24 * 60 * 60 * 1000;

export type DossierRow = {
  briefingText: string;
  versionHash: string;
  refreshedAt: Date;
};

export function hashDossierVersion(parts: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

/**
 * Lightweight version fingerprint from counts/timestamps. Used to detect
 * drift without running full live assembly.
 */
export async function computeDossierVersionHash(
  tenantId: string,
  customerActorId: string,
): Promise<string> {
  const [memoryAgg, taskCount, commitmentCount, eventAgg, directiveCount] =
    await Promise.all([
      prisma.customerMemoryEntry.aggregate({
        where: { tenantId, customerActorId, validUntil: null },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      prisma.inboxTask.count({
        where: {
          tenantId,
          status: { in: ["open", "processing"] },
          subjectActorId: customerActorId,
        },
      }),
      prisma.commitment.count({
        where: { tenantId, customerActorId, status: "open" },
      }),
      prisma.conversationEvent.aggregate({
        where: { tenantId, customerActorId },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      prisma.businessDirective.count({
        where: { tenantId, validUntil: null },
      }),
    ]);

  return hashDossierVersion({
    memoryCount: memoryAgg._count._all,
    memoryMax: memoryAgg._max.createdAt?.toISOString() ?? null,
    taskCount,
    commitmentCount,
    eventCount: eventAgg._count._all,
    eventMax: eventAgg._max.createdAt?.toISOString() ?? null,
    directiveCount,
  });
}

export function isDossierFresh(
  dossier: DossierRow,
  opts?: {
    currentVersionHash?: string | null;
    /** If memory (or other inputs) changed after refresh, treat as stale. */
    newestInputAt?: Date | null;
    now?: number;
  },
): boolean {
  const now = opts?.now ?? Date.now();
  const ageMs = now - dossier.refreshedAt.getTime();
  if (ageMs > DOSSIER_STALE_MS) return false;
  if (
    opts?.currentVersionHash &&
    opts.currentVersionHash !== dossier.versionHash
  ) {
    return false;
  }
  if (opts?.newestInputAt && opts.newestInputAt > dossier.refreshedAt) {
    return false;
  }
  return true;
}

/** Cheap drift signal for the briefing hot path (one aggregate). */
export async function loadNewestMemoryAt(
  tenantId: string,
  customerActorId: string,
): Promise<Date | null> {
  const agg = await prisma.customerMemoryEntry.aggregate({
    where: { tenantId, customerActorId, validUntil: null },
    _max: { createdAt: true },
  });
  return agg._max.createdAt;
}

export async function loadCustomerDossier(
  tenantId: string,
  customerActorId: string,
): Promise<DossierRow | null> {
  const row = await prisma.customerDossier.findUnique({
    where: {
      tenantId_customerActorId: { tenantId, customerActorId },
    },
    select: {
      briefingText: true,
      versionHash: true,
      refreshedAt: true,
    },
  });
  return row;
}

export async function upsertCustomerDossier(input: {
  tenantId: string;
  customerActorId: string;
  briefingText: string;
  versionHash: string;
  // Prisma's Json input is `InputJsonValue`, which a bare
  // `Record<string, unknown>` does not satisfy (unknown is not a JSON value).
  // Typing the field at the boundary avoids casting at both call sites below.
  briefingJson?: Prisma.InputJsonObject;
}): Promise<void> {
  const now = new Date();
  await prisma.customerDossier.upsert({
    where: {
      tenantId_customerActorId: {
        tenantId: input.tenantId,
        customerActorId: input.customerActorId,
      },
    },
    create: {
      tenantId: input.tenantId,
      customerActorId: input.customerActorId,
      briefingText: input.briefingText,
      briefingJson: input.briefingJson ?? {},
      versionHash: input.versionHash,
      refreshedAt: now,
    },
    update: {
      briefingText: input.briefingText,
      briefingJson: input.briefingJson ?? {},
      versionHash: input.versionHash,
      refreshedAt: now,
    },
  });
  logger.info("customer_dossier.upserted", {
    tenantId: input.tenantId,
    customerActorId: input.customerActorId,
    chars: input.briefingText.length,
    versionHash: input.versionHash,
  });
}
