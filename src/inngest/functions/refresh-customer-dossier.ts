// Refresh pre-computed CustomerDossier rows.
// Triggered after memory.consolidate and by an idle cron for stale rows.

import { inngest } from "@/inngest/client";
import { assembleAgentBriefingLive } from "@/lib/context/agent-briefing";
import {
  DOSSIER_STALE_MS,
  upsertCustomerDossier,
} from "@/lib/context/customer-dossier";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const IDLE_REFRESH_CAP = 25;

export const refreshCustomerDossier = inngest.createFunction(
  {
    id: "refresh-customer-dossier",
    retries: 1,
    debounce: {
      key: "event.data.tenantId + '-' + event.data.customerActorId",
      period: "30s",
    },
  },
  { event: "comms/dossier.refresh" },
  async ({ event, step }) => {
    const { tenantId, customerActorId } = event.data as {
      tenantId: string;
      customerActorId: string;
    };

    const result = await step.run("assemble-and-upsert", async () => {
      const live = await assembleAgentBriefingLive({
        tenantId,
        customerActorId,
        perspective: "provider",
        forceLive: true,
      });

      if (!live.text) {
        return { skipped: true as const, chars: 0, versionHash: live.versionHash };
      }

      await upsertCustomerDossier({
        tenantId,
        customerActorId,
        briefingText: live.text,
        versionHash: live.versionHash,
        briefingJson: {
          sectionIds: live.sections.map((s) => s.id),
          sectionCount: live.sections.length,
        },
      });

      return {
        skipped: false as const,
        chars: live.text.length,
        versionHash: live.versionHash,
      };
    });

    logger.info("customer_dossier.refresh.complete", {
      tenantId,
      customerActorId,
      ...result,
    });

    return result;
  },
);

/**
 * Idle cron: refresh dossiers older than DOSSIER_STALE_MS (or with a newer
 * memory entry than refreshedAt). Cap per run to avoid thundering herds.
 */
export const refreshStaleDossiers = inngest.createFunction(
  {
    id: "refresh-stale-dossiers",
    retries: 0,
  },
  { cron: "20 */6 * * *" },
  async ({ step }) => {
    const staleBefore = new Date(Date.now() - DOSSIER_STALE_MS);

    const candidates = await step.run("find-stale", async () => {
      return prisma.customerDossier.findMany({
        where: { refreshedAt: { lt: staleBefore } },
        orderBy: { refreshedAt: "asc" },
        take: IDLE_REFRESH_CAP,
        select: { tenantId: true, customerActorId: true },
      });
    });

    let enqueued = 0;
    for (const row of candidates) {
      await step.run(
        `enqueue-${row.tenantId}-${row.customerActorId}`,
        async () => {
          await inngest.send({
            name: "comms/dossier.refresh",
            data: {
              tenantId: row.tenantId,
              customerActorId: row.customerActorId,
            },
          });
        },
      );
      enqueued++;
    }

    logger.info("customer_dossier.idle_refresh", {
      candidates: candidates.length,
      enqueued,
    });

    return { candidates: candidates.length, enqueued };
  },
);
