// purge-stale-prospects: delete what a cold provider gave us by text (signup
// draft, sample quotes, imported customer lists, route plans) once they have
// gone 30 days without texting and never signed up. Customer lists hold other
// people's names and numbers, so they should not sit around unclaimed.

import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const PROSPECT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PURGE_BATCH = 200;

/** Unclaimed drafts with no edit and no inbound text since the cutoff. */
export async function findStaleProspectDraftIds(now: Date): Promise<string[]> {
  const cutoff = new Date(now.getTime() - PROSPECT_RETENTION_MS);
  const drafts = await prisma.providerSignupDraft.findMany({
    where: { claimedAt: null, updatedAt: { lt: cutoff } },
    select: { id: true, conversationId: true },
    orderBy: { updatedAt: "asc" },
    take: PURGE_BATCH,
  });
  const conversationIds = drafts
    .map((d) => d.conversationId)
    .filter((id): id is string => Boolean(id));
  const recent = conversationIds.length
    ? await prisma.conversation.findMany({
        where: { id: { in: conversationIds }, lastInboundAt: { gte: cutoff } },
        select: { id: true },
      })
    : [];
  const active = new Set(recent.map((c) => c.id));
  return drafts
    .filter((d) => !d.conversationId || !active.has(d.conversationId))
    .map((d) => d.id);
}

export const purgeStaleProspects = inngest.createFunction(
  { id: "purge-stale-prospects", retries: 1 },
  { cron: "30 8 * * *" },
  async ({ step }) => {
    const ids = await step.run("find-stale", () => findStaleProspectDraftIds(new Date()));
    if (ids.length === 0) return { deleted: 0 };
    // Sample quotes, customers and route plans cascade with the draft.
    const deleted = await step.run("delete", async () => {
      const result = await prisma.providerSignupDraft.deleteMany({
        where: { id: { in: ids }, claimedAt: null },
      });
      return result.count;
    });
    logger.info("prospect.purged_stale", { deleted });
    return { deleted };
  },
);
