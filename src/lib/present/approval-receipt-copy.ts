import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { buildApprovalReceiptUrl } from "@/lib/present/approval-receipt-url";

export type ApprovalReceiptCopyInput = {
  optionName: string;
  oneTimeCents: number;
  recurringCents: number;
  approvalReference: string;
  token: string;
  providerName: string;
};

const FORBIDDEN = [
  "quote sent",
  "quote accepted",
  "sent your quote",
  "quote was accepted",
  "we sent the quote",
];

function formatUsd(cents: number): string {
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${dollars.toLocaleString("en-US")}.${remainder.toString().padStart(2, "0")}`;
}

export function shortApprovalReference(approvalId: string): string {
  return approvalId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

export function resolveOptionName(
  option: { customerName?: unknown; comparisonLabel?: unknown } | undefined,
  optionIndex: number,
): string {
  const named =
    typeof option?.customerName === "string" ? option.customerName.trim() : "";
  if (named) return named;
  const label =
    typeof option?.comparisonLabel === "string"
      ? option.comparisonLabel.trim()
      : "";
  if (label) return label;
  return `Option ${optionIndex + 1}`;
}

/**
 * Customer-facing approval receipt. States the approved option, totals, a
 * short reference, and the stable /p/{token} link. The provider still owes
 * the written quote. Never claims the quote was sent or accepted.
 */
export function composeApprovalReceipt(input: ApprovalReceiptCopyInput): string {
  const receiptUrl = buildApprovalReceiptUrl(input.token);
  const lines = [
    `You approved ${input.optionName}.`,
    `One-time total: ${formatUsd(input.oneTimeCents)}.`,
  ];
  if (input.recurringCents > 0) {
    lines.push(`Recurring total: ${formatUsd(input.recurringCents)}.`);
  }
  lines.push(`Approval reference: ${input.approvalReference}.`);
  lines.push(`Receipt: ${receiptUrl}`);
  lines.push(
    `${input.providerName} will follow up with the written quote.`,
  );

  const body = stripEmDashes(lines.join(" "));
  const lower = body.toLowerCase();
  for (const phrase of FORBIDDEN) {
    if (lower.includes(phrase)) {
      throw new Error("approval receipt copy claimed a quote send or accept");
    }
  }
  return body;
}

export function receiptCopyIsTruthful(body: string): boolean {
  const lower = body.toLowerCase();
  // A one-time approval still owes the written quote; a plan sign-up is the
  // plan itself and says how to change or end it.
  const quoteReceipt = lower.includes("will follow up with the written quote");
  const planReceipt =
    lower.startsWith("you're signed up for") && body.includes(PLAN_RECEIPT_CHANGE_LINE);
  if (!quoteReceipt && !planReceipt) return false;
  if (!body.includes("https://village.example.com/p/")) return false;
  return FORBIDDEN.every((phrase) => !lower.includes(phrase));
}

// ─── Plan sign-up receipt ───────────────────────

export const PLAN_RECEIPT_CHANGE_LINE = "To make a change or end your plan, just text us.";
/**
 * The door sale's cancellation notice, word for word as the Present screen
 * shows it (village i18n Present.cancellationRights, version
 * PRESENT_CANCELLATION_RIGHTS_VERSION). The Present notice calls this text
 * the customer's copy, so it is never paraphrased. Whether this wording fits a
 * plan sale is with the founder (and counsel if needed).
 */
export const PLAN_RECEIPT_IN_HOME_LINE =
  "You may cancel additional in-home work within three business days. This copy on your phone is your notice. Contact your provider in writing to cancel.";

const PLAN_CADENCE: Record<string, string> = {
  weekly: "every week",
  every_2_weeks: "every 2 weeks",
  every_3_weeks: "every 3 weeks",
  every_4_weeks: "every 4 weeks",
  monthly: "every month",
};

export type PlanApprovalReceiptInput = {
  serviceName: string;
  frequency: string;
  pricePerVisitCents: number;
  /** YYYY-MM-DD */
  firstVisitDate: string;
  inHome: boolean;
  token: string;
};

/** "$85", or "$85.50" when there are cents. */
function visitPrice(cents: number): string {
  return cents % 100 === 0 ? `$${(cents / 100).toLocaleString("en-US")}` : formatUsd(cents);
}

/** Owner-typed names go into a customer text: no dashes, lowercase first word ("Lawn mowing" reads "lawn mowing"). */
function servicePhrase(name: string): string {
  const clean = stripEmDashes(name.replace(/\s+/g, " ").trim()) || "service";
  return clean.length > 1 && /[A-Z]/.test(clean[0]!) && /[a-z]/.test(clean[1]!)
    ? clean[0]!.toLowerCase() + clean.slice(1)
    : clean;
}

/**
 * "You're signed up for lawn mowing every 2 weeks at $85 a visit. First visit
 * Tue, Mar 2. Receipt: {url}. To make a change or end your plan, just text us."
 */
export function composePlanApprovalReceipt(input: PlanApprovalReceiptInput): string {
  const cadence = PLAN_CADENCE[input.frequency] ?? "on a regular schedule";
  const firstVisit = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${input.firstVisitDate}T12:00:00.000Z`));
  const lines = [
    `You're signed up for ${servicePhrase(input.serviceName)} ${cadence} at ${visitPrice(input.pricePerVisitCents)} a visit.`,
    `First visit ${firstVisit}.`,
    `Receipt: ${buildApprovalReceiptUrl(input.token)}.`,
    PLAN_RECEIPT_CHANGE_LINE,
  ];
  if (input.inHome) lines.push(PLAN_RECEIPT_IN_HOME_LINE);
  return stripEmDashes(lines.join(" "));
}
