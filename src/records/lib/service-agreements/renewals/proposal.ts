/**
 * The owner's renewal review, worked out from the plans up for renewal (pure).
 *
 * Prices: keep them, raise them by a percent rounded to the dollar ($85 + 5%
 * is $89), or set each plan type. Held back: anyone who owes money (worked
 * out), anyone the owner or Vinny named (selling, or the owner's pick), and
 * anyone with no phone to text. Everyone else gets the ask.
 */

export const RENEWAL_PRICE_MODES = ["keep", "raise", "set"] as const;
export type RenewalPriceMode = (typeof RENEWAL_PRICE_MODES)[number];

export const RENEWAL_HOLD_REASONS = ["owes_money", "selling", "owner", "no_phone"] as const;
export type RenewalHoldReason = (typeof RENEWAL_HOLD_REASONS)[number];

/** Reasons the owner (or Vinny on the owner's word) can give; the rest are worked out. */
export const RENEWAL_PICKED_HOLD_REASONS = ["selling", "owner"] as const;
export type RenewalPickedHoldReason = (typeof RENEWAL_PICKED_HOLD_REASONS)[number];

export const DEFAULT_RAISE_PERCENT = 5;

export type RenewalCandidate = {
  agreementId: string;
  customerId: string;
  customerName: string;
  hasPhone: boolean;
  planName: string;
  frequency: string;
  interval: number;
  oldPriceCents: number;
  /** Unpaid invoice balance with this business. */
  owedCents: number;
  seasonYear: number;
  firstVisitAt: Date;
  /** Visits the plan's rule makes in the new season. */
  visitCount: number;
};

export type RenewalProposalInput = {
  priceMode: RenewalPriceMode;
  raisePercent?: number | null;
  /** Group key to new price in cents, for "Set each". */
  setPrices?: Readonly<Record<string, number>> | null;
  /** Agreement id to a reason the owner gave. */
  holds?: Readonly<Record<string, RenewalPickedHoldReason>> | null;
};

export type RenewalGroup = {
  key: string;
  title: string;
  count: number;
  oldPriceCents: number;
  newPriceCents: number;
};

export type RenewalHeldBack = {
  agreementId: string;
  customerName: string;
  reason: RenewalHoldReason;
  owedCents: number;
};

export type RenewalIncluded = {
  agreementId: string;
  customerName: string;
  planName: string;
  groupKey: string;
  seasonYear: number;
  firstVisitAt: Date;
  oldPriceCents: number;
  newPriceCents: number;
};

export type RenewalProposal = {
  /** The season most plans renew into (the review's title). Null with no plans. */
  seasonYear: number | null;
  priceMode: RenewalPriceMode;
  raisePercent: number;
  groups: RenewalGroup[];
  planCount: number;
  /** Expected next season from the plans being asked, at the new prices. */
  totalCents: number;
  included: RenewalIncluded[];
  heldBack: RenewalHeldBack[];
  /** Fingerprint of who gets asked at what price; "start" refuses a stale one. */
  code: string;
};

/** $85 raised 5% is $89: whole dollars, rounded half up. */
export function raisedPriceCents(oldPriceCents: number, percent: number): number {
  const raised = (oldPriceCents * (100 + percent)) / 100;
  return Math.max(0, Math.round(raised / 100) * 100);
}

/** FNV-1a, hex: a short stable key that is safe in a URL and in client bundles. */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Plans are grouped by name, cadence and today's price. */
export function renewalGroupKey(
  c: Pick<RenewalCandidate, "planName" | "frequency" | "interval" | "oldPriceCents">,
): string {
  return shortHash(
    [c.planName.trim().toLowerCase(), c.frequency.toLowerCase(), c.interval, c.oldPriceCents].join(
      "|",
    ),
  );
}

const HOLD_ORDER: Record<RenewalHoldReason, number> = {
  owes_money: 0,
  selling: 1,
  owner: 2,
  no_phone: 3,
};

function holdFor(
  c: RenewalCandidate,
  picked: Readonly<Record<string, RenewalPickedHoldReason>>,
): RenewalHoldReason | null {
  if (c.owedCents > 0) return "owes_money";
  const pick = picked[c.agreementId];
  if (pick) return pick;
  if (!c.hasPhone) return "no_phone";
  return null;
}

function newPriceFor(
  oldPriceCents: number,
  key: string,
  input: RenewalProposalInput,
  raisePercent: number,
): number {
  if (input.priceMode === "raise") return raisedPriceCents(oldPriceCents, raisePercent);
  if (input.priceMode === "set") {
    const set = input.setPrices?.[key];
    return typeof set === "number" && Number.isInteger(set) && set > 0 ? set : oldPriceCents;
  }
  return oldPriceCents;
}

export function buildRenewalProposal(
  candidates: readonly RenewalCandidate[],
  input: RenewalProposalInput,
): RenewalProposal {
  const raisePercent =
    typeof input.raisePercent === "number" && Number.isFinite(input.raisePercent)
      ? input.raisePercent
      : DEFAULT_RAISE_PERCENT;
  const picked = input.holds ?? {};
  const included: RenewalIncluded[] = [];
  const heldBack: RenewalHeldBack[] = [];
  const groups = new Map<string, RenewalGroup>();
  const seasonCounts = new Map<number, number>();
  let totalCents = 0;

  for (const c of candidates) {
    const reason = holdFor(c, picked);
    if (reason) {
      heldBack.push({
        agreementId: c.agreementId,
        customerName: c.customerName,
        reason,
        owedCents: c.owedCents,
      });
      continue;
    }
    const key = renewalGroupKey(c);
    const newPriceCents = newPriceFor(c.oldPriceCents, key, input, raisePercent);
    included.push({
      agreementId: c.agreementId,
      customerName: c.customerName,
      planName: c.planName,
      groupKey: key,
      seasonYear: c.seasonYear,
      firstVisitAt: c.firstVisitAt,
      oldPriceCents: c.oldPriceCents,
      newPriceCents,
    });
    totalCents += newPriceCents * c.visitCount;
    seasonCounts.set(c.seasonYear, (seasonCounts.get(c.seasonYear) ?? 0) + 1);
    const group = groups.get(key);
    if (group) group.count += 1;
    else
      groups.set(key, {
        key,
        title: c.planName,
        count: 1,
        oldPriceCents: c.oldPriceCents,
        newPriceCents,
      });
  }

  heldBack.sort(
    (a, b) =>
      HOLD_ORDER[a.reason] - HOLD_ORDER[b.reason] || a.customerName.localeCompare(b.customerName),
  );
  included.sort((a, b) => a.customerName.localeCompare(b.customerName));
  const groupList = [...groups.values()].sort(
    (a, b) => b.count - a.count || a.title.localeCompare(b.title),
  );
  let seasonYear: number | null = null;
  for (const [year, count] of seasonCounts) {
    if (seasonYear == null || count > (seasonCounts.get(seasonYear) ?? 0)) seasonYear = year;
  }
  if (seasonYear == null && candidates.length > 0) seasonYear = candidates[0]!.seasonYear;

  const code = shortHash(
    JSON.stringify([
      included.map((i) => [i.agreementId, i.newPriceCents]).sort(),
      heldBack.map((h) => [h.agreementId, h.reason]).sort(),
    ]),
  );

  return {
    seasonYear,
    priceMode: input.priceMode,
    raisePercent,
    groups: groupList,
    planCount: included.length,
    totalCents,
    included,
    heldBack,
    code,
  };
}
