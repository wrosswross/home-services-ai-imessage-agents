import "server-only";

import { inngest } from "@/records/inngest/client";
import { prisma } from "@/records/lib/prisma";

import { loadRenewalContext } from "./candidates";
import {
  buildRenewalProposal,
  shortHash,
  type RenewalProposal,
  type RenewalProposalInput,
} from "./proposal";
import { renewalSchedule, seasonEndExclusive } from "./season-dates";

export type StartRenewalsResult =
  | {
      ok: true;
      proposal: RenewalProposal;
      renewalIds: string[];
      asked: number;
      heldBack: number;
      /** Plans whose deadline would fall after their first visit; not asked. */
      tooLate: number;
      /** Earliest time an ask goes out. */
      noticeAt: Date | null;
      /** False when comms could not be told; the rows exist and a re-send retries. */
      queued: boolean;
    }
  | { ok: false; reason: "nothing_to_send" | "proposal_changed"; proposal: RenewalProposal };

function eventWasAccepted(result: unknown): boolean {
  const ids = (result as { ids?: unknown } | null)?.ids;
  return Array.isArray(ids) && ids.length > 0;
}

/**
 * The owner's "Send N texts": records one renewal row per plan for the new
 * season (held-back plans too, so the review remembers them) and tells
 * The messaging side to text the asks. Nothing restarts here: a plan only moves
 * into the new season on the customer's yes (respond.ts).
 *
 * `expectedCode` is the review's fingerprint: when the plans or prices changed
 * since the owner looked (a payment came in, a plan ended), nothing is sent.
 */
export async function startRenewals(
  input: RenewalProposalInput & {
    providerProfileId: string;
    expectedCode?: string | null;
    now?: Date;
  },
): Promise<StartRenewalsResult> {
  const now = input.now ?? new Date();
  const context = await loadRenewalContext(input.providerProfileId, now);
  const proposal = buildRenewalProposal(context.candidates, input);
  if (input.expectedCode && input.expectedCode !== proposal.code) {
    return { ok: false, reason: "proposal_changed", proposal };
  }
  if (proposal.included.length === 0) return { ok: false, reason: "nothing_to_send", proposal };

  const byId = new Map(context.candidates.map((c) => [c.agreementId, c]));
  const askedIds: string[] = [];
  let tooLate = 0;
  let earliestNotice: Date | null = null;

  await prisma.$transaction(async (tx) => {
    for (const plan of proposal.included) {
      const season = context.seasons.get(plan.agreementId);
      const candidate = byId.get(plan.agreementId);
      if (!season || !candidate) continue;
      const schedule = renewalSchedule({
        seasonYear: plan.seasonYear,
        season,
        firstVisitAt: plan.firstVisitAt,
        now,
        timeZone: context.timeZone,
      });
      if (!schedule) {
        tooLate += 1;
        continue;
      }
      const data = {
        oldPriceCents: plan.oldPriceCents,
        newPriceCents: plan.newPriceCents,
        heldBackReason: null,
        noticeAt: schedule.noticeAt,
        remindAt: schedule.remindAt,
        respondBy: schedule.respondBy,
        // The new price starts the day after last season, so every visit of
        // last season (even one invoiced late) keeps last season's price.
        effectiveFrom: seasonEndExclusive(plan.seasonYear - 1, season, context.timeZone),
        firstVisitAt: plan.firstVisitAt,
        changeFrequency: null,
        changeInterval: null,
      };
      const row = await tx.serviceAgreementRenewal.upsert({
        where: {
          agreementId_seasonYear: { agreementId: plan.agreementId, seasonYear: plan.seasonYear },
        },
        create: {
          providerProfileId: input.providerProfileId,
          agreementId: plan.agreementId,
          seasonYear: plan.seasonYear,
          ...data,
        },
        update: data,
        select: { id: true },
      });
      askedIds.push(row.id);
      if (!earliestNotice || schedule.noticeAt.getTime() < earliestNotice.getTime()) {
        earliestNotice = schedule.noticeAt;
      }
    }

    for (const held of proposal.heldBack) {
      const candidate = byId.get(held.agreementId);
      const season = context.seasons.get(held.agreementId);
      if (!candidate || !season) continue;
      // Held-back plans keep the season's deadline: never asked, they can't
      // have a yes, so the plan ends when it passes (lapse.ts). Asking them
      // before then (sending again without the hold) moves them into the asks.
      const schedule = renewalSchedule({
        seasonYear: candidate.seasonYear,
        season,
        firstVisitAt: candidate.firstVisitAt,
        now,
        timeZone: context.timeZone,
      });
      const respondBy =
        schedule?.respondBy ?? new Date(candidate.firstVisitAt.getTime() - 24 * 60 * 60 * 1000);
      await tx.serviceAgreementRenewal.upsert({
        where: {
          agreementId_seasonYear: {
            agreementId: held.agreementId,
            seasonYear: candidate.seasonYear,
          },
        },
        create: {
          providerProfileId: input.providerProfileId,
          agreementId: held.agreementId,
          seasonYear: candidate.seasonYear,
          oldPriceCents: candidate.oldPriceCents,
          newPriceCents: candidate.oldPriceCents,
          heldBackReason: held.reason,
          respondBy,
          effectiveFrom: seasonEndExclusive(candidate.seasonYear - 1, season, context.timeZone),
          firstVisitAt: candidate.firstVisitAt,
        },
        update: { heldBackReason: held.reason, respondBy },
      });
    }
  });

  let queued = askedIds.length === 0;
  if (askedIds.length > 0) {
    try {
      const sent = await inngest.send({
        id: `renewals-started:${input.providerProfileId}:${shortHash(askedIds.slice().sort().join(","))}`,
        name: "comms/renewals.started",
        data: {
          providerProfileId: input.providerProfileId,
          seasonYear: proposal.seasonYear ?? new Date(now).getUTCFullYear() + 1,
          renewalIds: askedIds,
        },
      });
      queued = eventWasAccepted(sent);
    } catch (err) {
      console.error("[renewals] Could not hand the asks to comms", {
        providerProfileId: input.providerProfileId,
        count: askedIds.length,
        err,
      });
    }
  }

  return {
    ok: true,
    proposal,
    renewalIds: askedIds,
    asked: askedIds.length,
    heldBack: proposal.heldBack.length,
    tooLate,
    noticeAt: earliestNotice,
    queued,
  };
}
