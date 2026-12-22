import { deriveFocusReason, deriveLane } from "./lanes";
import {
  ATTENTION_RANK,
  NEAR_TERM_MS,
  type AttentionCandidate,
  type AttentionFact,
  type AttentionItem,
  type AttentionRankBand,
} from "./types";

export type RecommendNextResult = {
  items: AttentionItem[];
  recommendedItemId: string | null;
  recommendedAction: AttentionItem["action"] | null;
  reason: string | null;
  facts: AttentionFact[];
};

function isBlockedNearTerm(candidate: AttentionCandidate, nowMs: number): boolean {
  if (candidate.dueAtMs == null) return false;
  if (candidate.dueAtMs < nowMs) return false;
  if (candidate.dueAtMs > nowMs + NEAR_TERM_MS) return false;
  // Invoice dueAt is a payment date, not a work-block deadline.
  if (candidate.source === "invoice") return false;
  return (
    candidate.action === "booking_response" ||
    candidate.action === "schedule_review" ||
    candidate.action === "crew_issue_review" ||
    candidate.action === "contact_repair"
  );
}

function isExplicitRequest(candidate: AttentionCandidate): boolean {
  return (
    candidate.signal === "customer_request" ||
    candidate.signal === "crew_request" ||
    candidate.action === "booking_response" ||
    candidate.action === "schedule_review" ||
    candidate.action === "crew_issue_review"
  );
}

function isFinancialUrgency(candidate: AttentionCandidate): boolean {
  return candidate.signal === "delivery_failure" || candidate.action === "reminder";
}

export function rankBandFor(candidate: AttentionCandidate, nowMs: number): AttentionRankBand {
  if (isBlockedNearTerm(candidate, nowMs)) return ATTENTION_RANK.blockedNearTerm;
  if (isExplicitRequest(candidate)) return ATTENTION_RANK.explicitRequest;
  if (isFinancialUrgency(candidate)) return ATTENTION_RANK.financialUrgency;
  return ATTENTION_RANK.age;
}

function reasonForBand(band: AttentionRankBand): string {
  switch (band) {
    case 0:
      return "Blocked near-term work";
    case 1:
      return "Explicit customer or crew request";
    case 2:
      return "Financial urgency";
    default:
      return "Oldest unresolved item";
  }
}

function compareCandidates(
  a: AttentionCandidate & { rankBand: AttentionRankBand },
  b: AttentionCandidate & { rankBand: AttentionRankBand },
): number {
  if (a.rankBand !== b.rankBand) return a.rankBand - b.rankBand;
  const byAge = a.createdAt.localeCompare(b.createdAt);
  if (byAge !== 0) return byAge;
  return a.id.localeCompare(b.id);
}

function toItem(
  candidate: AttentionCandidate,
  rankBand: AttentionRankBand,
): AttentionItem {
  const reason = reasonForBand(rankBand);
  return {
    id: candidate.id,
    source: candidate.source,
    action: candidate.action,
    title: candidate.title,
    preview: candidate.preview,
    href: candidate.href,
    createdAt: candidate.createdAt,
    taskId: candidate.taskId,
    entityKind: candidate.entityKind,
    entityId: candidate.entityId,
    amountCents: candidate.amountCents,
    reason,
    facts: [
      ...candidate.facts,
      { key: "rankBand", value: String(rankBand) },
      { key: "action", value: candidate.action },
    ],
    rankBand,
    lane: deriveLane(candidate),
    focusReason: deriveFocusReason(candidate),
    delivery: null,
    vinny: candidate.vinny ?? null,
  };
}

/**
 * Deterministic next-item ranking. Lower rankBand wins, then older createdAt,
 * then id. Every recommendation carries the reason and source facts used.
 */
export function recommendNext(
  candidates: readonly AttentionCandidate[],
  now: Date = new Date(),
): RecommendNextResult {
  const nowMs = now.getTime();
  const ranked = candidates
    .map((candidate) => ({ ...candidate, rankBand: rankBandFor(candidate, nowMs) }))
    .sort(compareCandidates)
    .map((candidate) => toItem(candidate, candidate.rankBand));

  const recommended = ranked[0] ?? null;
  return {
    items: ranked,
    recommendedItemId: recommended?.id ?? null,
    recommendedAction: recommended?.action ?? null,
    reason: recommended?.reason ?? null,
    facts: recommended?.facts ?? [],
  };
}
