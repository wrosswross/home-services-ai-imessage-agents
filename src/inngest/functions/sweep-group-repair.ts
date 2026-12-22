// sweep-group-repair: heal/link stranded 1:1 customer threads to an existing
// customer_group. It no longer creates new Blooio rooms from this cron.
//
// Blooio group creation can fail (customer_provider_group.create_failed), and
// the 1:1 fallback leaves the customer in a homeowner_dm the provider cannot
// see. This cron finds active attributed homeowner_dm conversations and
// only calls resolveCustomerCoordinationSmsTarget when a live group already
// exists (heal/link). It does not create a new room.
//
// Guardrails (mirror sweep-open-loops):
//   - budget per run (HEALS_PER_RUN)
//   - reserve-before-act via ConversationEvent
//   - hard cap per conversation (MAX_HEALS_PER_CONVERSATION)
//   - exclude SMS-suppressed customer phones in the candidate filter

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { inngest } from "@/lib/inngest";
import {
  findExistingCustomerGroup,
  resolveCustomerCoordinationSmsTarget,
  resolveProviderPhone,
} from "@/lib/delivery/customer-provider-group";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { isSmsSuppressed } from "@/lib/suppression/sms";

const HEALS_PER_RUN = 5;
const CANDIDATE_SCAN_LIMIT = 40;
const MAX_HEALS_PER_CONVERSATION = 3;
const HEAL_COOLDOWN_HOURS = 24;

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

type HealCandidate = {
  conversationId: string;
  tenantId: string;
  customerActorId: string;
  customerPhoneE164: string;
};

async function findHealCandidates(): Promise<HealCandidate[]> {
  const rows = await prisma.conversation.findMany({
    where: {
      mode: "homeowner_dm",
      active: true,
      // Attributed: linked provider column set, or tenant is a real provider
      // (not the Village house intake tenant).
      OR: [
        { linkedProviderProfileId: { not: null } },
        { tenantId: { not: VILLAGE_HOUSE_TENANT_ID } },
      ],
      participants: {
        some: {
          role: "homeowner",
          removedAt: null,
          phoneE164: { not: null },
        },
      },
    },
    select: {
      id: true,
      tenantId: true,
      linkedProviderProfileId: true,
      participants: {
        where: { role: "homeowner", removedAt: null, phoneE164: { not: null } },
        select: { actorId: true, phoneE164: true },
        take: 1,
      },
    },
    orderBy: { updatedAt: "asc" },
    take: CANDIDATE_SCAN_LIMIT,
  });

  const candidates: HealCandidate[] = [];
  for (const row of rows) {
    const participant = row.participants[0];
    if (!participant?.phoneE164 || !participant.actorId) continue;
    const phone = tryNormalizePhone(participant.phoneE164);
    if (!phone) continue;

    // Exclude suppressed phones before acting.
    if (await isSmsSuppressed(phone)) {
      logger.info("sweep_group_repair.skip_suppressed", {
        conversationId: row.id,
        tenantId: row.tenantId,
      });
      continue;
    }

    candidates.push({
      conversationId: row.id,
      tenantId: row.tenantId,
      customerActorId: participant.actorId,
      customerPhoneE164: phone,
    });
  }
  return candidates;
}

async function reserveHeal(opts: {
  tenantId: string;
  conversationId: string;
  customerActorId: string;
}): Promise<boolean> {
  try {
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId: opts.conversationId,
        customerActorId: opts.customerActorId,
        kind: "status_change",
        summary: "Group repair sweeper attempted customer_group heal",
        metadata: {
          source: "group_repair_sweeper",
          reservedAt: new Date().toISOString(),
        },
      },
    });
    return true;
  } catch (err) {
    logger.error("sweep_group_repair.reserve_failed", {
      conversationId: opts.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

async function healCountAndLastAt(
  conversationId: string,
): Promise<{ count: number; lastAt: Date | null }> {
  const events = await prisma.conversationEvent.findMany({
    where: {
      conversationId,
      kind: "status_change",
    },
    select: { createdAt: true, metadata: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  let count = 0;
  let lastAt: Date | null = null;
  for (const event of events) {
    const meta = (event.metadata ?? {}) as Record<string, unknown>;
    if (meta.source !== "group_repair_sweeper") continue;
    count += 1;
    if (!lastAt) lastAt = event.createdAt;
  }
  return { count, lastAt };
}

export const sweepGroupRepair = inngest.createFunction(
  { id: "sweep-group-repair", retries: 1 },
  { cron: "15 */6 * * *" },
  async ({ step }) => {
    const candidates = await step.run("find-candidates", async () => {
      return findHealCandidates();
    });

    let healed = 0;
    let skipped = 0;
    let failed = 0;

    for (const candidate of candidates) {
      if (healed >= HEALS_PER_RUN) break;

      const outcome = await step.run(`heal-${candidate.conversationId}`, async () => {
        const history = await healCountAndLastAt(candidate.conversationId);
        if (history.count >= MAX_HEALS_PER_CONVERSATION) {
          return "capped" as const;
        }
        if (history.lastAt && history.lastAt > hoursAgo(HEAL_COOLDOWN_HOURS)) {
          return "cooldown" as const;
        }

        const provider = await resolveProviderPhone(candidate.tenantId);
        const existingGroup = provider.phoneE164
          ? await findExistingCustomerGroup({
              tenantId: candidate.tenantId,
              customerPhoneE164: candidate.customerPhoneE164,
              providerPhoneE164: provider.phoneE164,
            })
          : null;
        if (!existingGroup) {
          logger.info("sweep_group_repair.skip_no_existing_group", {
            tenantId: candidate.tenantId,
            conversationId: candidate.conversationId,
          });
          return "no_existing_group" as const;
        }

        const reserved = await reserveHeal({
          tenantId: candidate.tenantId,
          conversationId: candidate.conversationId,
          customerActorId: candidate.customerActorId,
        });
        if (!reserved) return "reserve_failed" as const;

        const target = await resolveCustomerCoordinationSmsTarget({
          tenantId: candidate.tenantId,
          customerPhoneE164: candidate.customerPhoneE164,
        });

        if (target?.isGroup) {
          logger.info("sweep_group_repair.healed", {
            tenantId: candidate.tenantId,
            fromConversationId: candidate.conversationId,
            groupConversationId: target.conversationId,
          });
          return "healed" as const;
        }

        logger.warn("sweep_group_repair.heal_failed", {
          tenantId: candidate.tenantId,
          conversationId: candidate.conversationId,
          reason: target?.fallbackReason ?? "no_target",
        });
        return "failed" as const;
      });

      if (outcome === "healed") healed += 1;
      else if (outcome === "failed" || outcome === "reserve_failed") failed += 1;
      else skipped += 1;
    }

    return { candidates: candidates.length, healed, skipped, failed };
  },
);
