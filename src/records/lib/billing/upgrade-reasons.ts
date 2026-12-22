/**
 * Every reason the upgrade sheet opens, and what each one sells.
 *
 * One sheet, many reasons (billing plan Slice B). API routes return
 * `{ error, upgrade: UpgradePayload }` with status 403; the client hands the
 * payload to `openUpgradeSheet`. Copy lives in the `Upgrade` i18n namespace,
 * keyed by reason.
 */

export const UPGRADE_REASONS = [
  "quote_cap",
  "invoice_cap",
  "vinny_free",
  "vinny_overage",
  "crew_free",
  "crew_seat",
  "review_requests",
  "calendar_invites",
  "services",
  "analytics_job",
  "embed",
  "export",
  "proposals",
  // No blocked action: the 80% heads-up and other plain "Upgrade to Lite" links.
  "plan_lite",
] as const;

export type UpgradeReason = (typeof UPGRADE_REASONS)[number];

/** Plan the sheet sells. Seats and Vinny overage sell an add-on on the current plan. */
export type UpgradeTarget = "GROWTH" | "SCALE";

/** Which sheet art to show. Lite and Pro match the plan being sold; welcome art celebrates one just bought. */
export type UpgradeImage = "lite" | "pro" | "credits" | "welcomeLite" | "welcomePro";

/** A perk line on the sheet's "Also in Lite / Also in Pro" list. */
export type PerkKey =
  | "quotes"
  | "invoices"
  | "vinny"
  | "crew"
  | "comms"
  | "fee"
  | "proposals"
  | "analyticsJob"
  | "embed"
  | "export";

export type UpgradeMeter = "quotes" | "invoices" | "vinny" | "seats";

type ReasonMeta = {
  target: UpgradeTarget;
  image: UpgradeImage;
  /** The perk this reason is already about, so the list doesn't repeat it. */
  perk: PerkKey | null;
  meter: UpgradeMeter | null;
  /** Hard stops keep the blocked work: closing means "keep as a draft". */
  keepsDraft: boolean;
};

export const REASON_META: Record<UpgradeReason, ReasonMeta> = {
  quote_cap: { target: "GROWTH", image: "lite", perk: "quotes", meter: "quotes", keepsDraft: true },
  invoice_cap: { target: "GROWTH", image: "lite", perk: "invoices", meter: "invoices", keepsDraft: true },
  vinny_free: { target: "GROWTH", image: "lite", perk: "vinny", meter: "vinny", keepsDraft: false },
  vinny_overage: { target: "GROWTH", image: "credits", perk: null, meter: "vinny", keepsDraft: false },
  crew_free: { target: "GROWTH", image: "lite", perk: "crew", meter: null, keepsDraft: false },
  crew_seat: { target: "GROWTH", image: "lite", perk: null, meter: "seats", keepsDraft: false },
  review_requests: { target: "GROWTH", image: "lite", perk: "comms", meter: null, keepsDraft: false },
  calendar_invites: { target: "GROWTH", image: "lite", perk: "comms", meter: null, keepsDraft: false },
  services: { target: "GROWTH", image: "lite", perk: null, meter: null, keepsDraft: false },
  analytics_job: { target: "SCALE", image: "pro", perk: "analyticsJob", meter: null, keepsDraft: false },
  embed: { target: "SCALE", image: "pro", perk: "embed", meter: null, keepsDraft: false },
  export: { target: "SCALE", image: "pro", perk: "export", meter: null, keepsDraft: false },
  proposals: { target: "SCALE", image: "pro", perk: "proposals", meter: null, keepsDraft: false },
  plan_lite: { target: "GROWTH", image: "lite", perk: null, meter: null, keepsDraft: false },
};

const PLAN_PERKS: Record<UpgradeTarget, readonly PerkKey[]> = {
  GROWTH: ["quotes", "invoices", "vinny", "crew", "comms", "fee"],
  SCALE: ["vinny", "crew", "analyticsJob", "embed", "export"],
};

/** Up to three perks of the plan being sold, skipping the one the reason is about. */
export function perksFor(target: UpgradeTarget, skip: PerkKey | null, count = 3): PerkKey[] {
  return PLAN_PERKS[target].filter((perk) => perk !== skip).slice(0, count);
}

export type UpgradePayload = {
  reason: UpgradeReason;
  /** Units used this cycle (quotes, invoices, Vinny tasks) or active seats. */
  used?: number;
  /** Units included on the current plan. */
  included?: number;
  /** ISO timestamp the monthly credits reset. */
  resetsOn?: string;
  /** Whose document or crew member the blocked action was for, when known. */
  subjectName?: string | null;
  /** Draft saved past the cap, so the sheet can send it after upgrading. */
  documentId?: string;
};

function isReason(value: unknown): value is UpgradeReason {
  return typeof value === "string" && (UPGRADE_REASONS as readonly string[]).includes(value);
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** Reads `upgrade` off an API error body. Unknown reasons return null. */
export function parseUpgradePayload(value: unknown): UpgradePayload | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  // Accept both the error body (`{ upgrade: {...} }`) and the payload itself.
  const body = raw.upgrade && typeof raw.upgrade === "object" ? (raw.upgrade as Record<string, unknown>) : raw;
  // Older crew responses said "cap"; Apple's Vinny path says "vinny_pack".
  const reason = body.reason === "vinny_pack" ? "vinny_overage" : body.reason;
  if (!isReason(reason)) return null;
  return {
    reason,
    used: optionalNumber(body.used),
    included: optionalNumber(body.included) ?? optionalNumber(body.cap),
    resetsOn: optionalString(body.resetsOn),
    subjectName: optionalString(body.subjectName) ?? null,
    documentId: optionalString(body.documentId),
  };
}

/** Thrown by client helpers when the server refused with an upgrade payload. */
export class UpgradeRequiredError extends Error {
  readonly upgrade: UpgradePayload;
  constructor(message: string, upgrade: UpgradePayload) {
    super(message);
    this.name = "UpgradeRequiredError";
    this.upgrade = upgrade;
  }
}

/** Standard body for a route that refuses because the plan doesn't cover it. */
export function upgradeErrorBody(message: string, upgrade: UpgradePayload) {
  return { error: message, upgrade };
}
