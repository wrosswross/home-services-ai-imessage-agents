import "server-only";

import { loadRenewalContext } from "./candidates";
import { firstNameOf, renewalAskText, renewalDeadline } from "./copy";
import {
  buildRenewalProposal,
  type RenewalHoldReason,
  type RenewalPriceMode,
  type RenewalProposal,
  type RenewalProposalInput,
} from "./proposal";
import { renewalSchedule } from "./season-dates";

/** What the review sheet, the chat card and Vinny read. JSON-safe. */
export type RenewalPreview = {
  seasonYear: number | null;
  priceMode: RenewalPriceMode;
  raisePercent: number;
  planCount: number;
  totalCents: number;
  code: string;
  groups: Array<{
    key: string;
    title: string;
    count: number;
    oldPriceCents: number;
    newPriceCents: number;
  }>;
  heldBack: Array<{
    agreementId: string;
    customerName: string;
    reason: RenewalHoldReason;
    owedCents: number;
  }>;
  /** Who gets the ask, so the owner can hold someone back in the review. */
  included: Array<{ agreementId: string; customerName: string; planName: string }>;
  /** "Feb 8", or null when there is no room for a reminder. */
  reminderLabel: string | null;
  /** "Feb 15" */
  respondByLabel: string | null;
  /** The ask as the first customer reads it. */
  sampleText: string | null;
};

export function serializeRenewalPreview(
  proposal: RenewalProposal,
  extra: Pick<RenewalPreview, "reminderLabel" | "respondByLabel" | "sampleText">,
): RenewalPreview {
  return {
    seasonYear: proposal.seasonYear,
    priceMode: proposal.priceMode,
    raisePercent: proposal.raisePercent,
    planCount: proposal.planCount,
    totalCents: proposal.totalCents,
    code: proposal.code,
    groups: proposal.groups.map((g) => ({ ...g })),
    heldBack: proposal.heldBack.map((h) => ({ ...h })),
    included: proposal.included.map((i) => ({
      agreementId: i.agreementId,
      customerName: i.customerName,
      planName: i.planName,
    })),
    ...extra,
  };
}

/** The review for `input`, worked out from today's plans. */
export async function loadRenewalPreview(
  providerProfileId: string,
  input: RenewalProposalInput,
  now: Date = new Date(),
): Promise<RenewalPreview> {
  const context = await loadRenewalContext(providerProfileId, now);
  const proposal = buildRenewalProposal(context.candidates, input);
  const first = proposal.included[0];
  const season = first ? context.seasons.get(first.agreementId) : undefined;
  const schedule =
    first && season
      ? renewalSchedule({
          seasonYear: first.seasonYear,
          season,
          firstVisitAt: first.firstVisitAt,
          now,
          timeZone: context.timeZone,
        })
      : null;

  let sampleText: string | null = null;
  if (first && schedule) {
    sampleText = renewalAskText({
      firstName: firstNameOf(first.customerName),
      businessName: context.businessName,
      planName: first.planName,
      firstVisitAt: first.firstVisitAt,
      newPriceCents: first.newPriceCents,
      oldPriceCents: first.oldPriceCents,
      respondBy: schedule.respondBy,
      timeZone: context.timeZone,
    });
  }

  return serializeRenewalPreview(proposal, {
    reminderLabel: schedule?.remindAt ? renewalDeadline(schedule.remindAt, context.timeZone) : null,
    respondByLabel: schedule ? renewalDeadline(schedule.respondBy, context.timeZone) : null,
    sampleText,
  });
}
