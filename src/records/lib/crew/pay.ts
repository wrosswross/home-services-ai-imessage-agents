export type CrewPayType = "flat_per_job" | "hourly" | "per_unit" | "pct_revenue" | "pct_profit";

export interface CrewPayRule {
  payType: CrewPayType;
  /** Used by flat_per_job, hourly, per_unit; integer cents */
  rateCents?: number;
  /** Used by pct_revenue / pct_profit. 0 to 100 */
  ratePct?: number;
  unitLabel?: string;
}

export interface CrewPayContext {
  hoursWorked?: number;
  unitCount?: number;
  /** Integer cents */
  revenueCents?: number;
  /** Integer cents: revenue − expenses */
  profitCents?: number;
}

/**
 * Resolves a crew compensation rule + job context into a locked-in flat amount.
 * Returns null when required inputs for the chosen pay type are absent.
 * The result is always rounded to the nearest cent.
 */
export function resolveCrewPayCents(rule: CrewPayRule, ctx: CrewPayContext): number | null {
  switch (rule.payType) {
    case "flat_per_job":
      return rule.rateCents ?? null;

    case "hourly":
      if (rule.rateCents == null || ctx.hoursWorked == null) return null;
      return Math.round(rule.rateCents * ctx.hoursWorked);

    case "per_unit":
      if (rule.rateCents == null || ctx.unitCount == null) return null;
      return Math.round(rule.rateCents * ctx.unitCount);

    case "pct_revenue":
      if (rule.ratePct == null || ctx.revenueCents == null) return null;
      return Math.round((rule.ratePct / 100) * ctx.revenueCents);

    case "pct_profit":
      if (rule.ratePct == null || ctx.profitCents == null) return null;
      return Math.round((rule.ratePct / 100) * ctx.profitCents);

    default:
      return null;
  }
}

/** Human-readable label for a pay rule, used in SMS and UI. */
export function formatPayRule(rule: CrewPayRule): string {
  const fmt = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  switch (rule.payType) {
    case "flat_per_job":
      return rule.rateCents != null ? `${fmt(rule.rateCents)} flat` : "Flat rate";
    case "hourly":
      return rule.rateCents != null ? `${fmt(rule.rateCents)}/hr` : "Hourly";
    case "per_unit":
      return rule.rateCents != null
        ? `${fmt(rule.rateCents)} per ${rule.unitLabel ?? "unit"}`
        : "Per unit";
    case "pct_revenue":
      return rule.ratePct != null ? `${rule.ratePct}% of revenue` : "% of revenue";
    case "pct_profit":
      return rule.ratePct != null ? `${rule.ratePct}% of profit` : "% of profit";
    default:
      return "Custom";
  }
}
