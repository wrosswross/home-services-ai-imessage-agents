/**
 * Shared crew assignment / dispatch SMS body builder.
 *
 * Booking-assign (`assign-to-booking`), standalone dispatch create, and
 * reassign all route through here so crew get one consistent payload:
 * job name, when, client + phone, maps link, pay (when E4 visibility allows),
 * and a details link for the long tail (scope / notes).
 */

import { formatJobAddress, type JobAddressParts } from "@/records/lib/address/format-job-address";
import { formatBookingDateTimeLabel } from "@/records/lib/calendar/wall-clock";
import { getSiteUrl } from "@/records/lib/site-url";
import { shouldIncludeOwnPayInAssignmentMessage } from "@/records/lib/crew/pay-visibility";
import { formatPhone } from "@/records/lib/format/phone";

/** Keep inline scope / notes short; longer content lives on the dispatch page. */
const MAX_INLINE_SCOPE_CHARS = 90;
const MAX_INLINE_NOTES_CHARS = 80;

export type AssignmentMessageAddress = JobAddressParts;

export type AssignmentMessageKind = "assignment" | "dispatch" | "reassign";

export type AssignmentMessageDay = {
  startsAt: Date;
};

export type AssignmentMessageInput = {
  kind: AssignmentMessageKind;
  /** Service / job name (headline under the opener). */
  serviceName: string;
  /** Itemized scope (service + subservice lines). Long lists stay off SMS. */
  scopeLines?: string[];
  /** Provider notes for the crew. Long notes stay off SMS. */
  providerNotes?: string | null;
  customerFirstName: string;
  customerPhone?: string | null;
  scheduledAt: Date;
  /** Provider IANA zone so the When line can tag ET / CT / MT / PT. */
  timeZone?: string | null;
  /** Multi-day schedule; when length > 1, prints a bullet list. */
  days?: AssignmentMessageDay[];
  address: AssignmentMessageAddress;
  /** Locked-in compensation in cents. */
  payAmountCents?: number | null;
  /** Optional richer pay label; wins over formatting payAmountCents. */
  payLabel?: string | null;
  /** ProviderProfile.crewPayVisibility; gates the Pay line. */
  crewPayVisibility?: string | null;
  /** Absolute `/crew/dispatch/[token]` URL (or null to omit). */
  detailsUrl?: string | null;
};

const HEADLINES: Record<AssignmentMessageKind, string> = {
  assignment: "New job assignment from Village:",
  dispatch: "New dispatch from Village:",
  reassign: "You've been assigned a job on Village:",
};

/**
 * `scheduledAt` is a wall-clock instant: its UTC Y/M/D/H/M *are* the calendar
 * slot the provider picked (see `src/lib/calendar/date-keys.ts`).
 */
export function formatAssignmentWhen(at: Date, timeZone?: string | null): string {
  return formatBookingDateTimeLabel(at, timeZone);
}

/** Apple Maps deep link; iMessage/SMS make plain https URLs tappable. */
export function buildAppleMapsLink(address: AssignmentMessageAddress): string | null {
  const formatted = formatJobAddress(address).trim();
  if (!formatted) return null;
  return `https://maps.apple.com/?q=${encodeURIComponent(formatted)}`;
}

export function buildDispatchDetailsUrl(token: string, siteUrl?: string): string {
  const origin = (siteUrl ?? getSiteUrl()).replace(/\/$/, "");
  return `${origin}/crew/dispatch/${token}`;
}

function formatPayDollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function compactScopeLine(scopeLines: string[] | undefined, serviceName: string): string | null {
  if (!scopeLines || scopeLines.length === 0) return null;
  const parts = scopeLines.map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  // Skip a lone scope that just repeats the title line.
  if (parts.length === 1 && parts[0]!.toLowerCase() === serviceName.trim().toLowerCase()) {
    return null;
  }
  const joined = parts.join(", ");
  if (joined.length > MAX_INLINE_SCOPE_CHARS) return null;
  return joined;
}

function compactNotesLine(notes: string | null | undefined): string | null {
  const trimmed = notes?.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_INLINE_NOTES_CHARS) return null;
  return trimmed;
}

function formatWhenBlock(
  scheduledAt: Date,
  days: AssignmentMessageDay[] | undefined,
  timeZone?: string | null,
): string {
  if (days && days.length > 1) {
    return `When:\n${days.map((d) => `  • ${formatAssignmentWhen(d.startsAt, timeZone)}`).join("\n")}`;
  }
  const at = days?.[0]?.startsAt ?? scheduledAt;
  return `When: ${formatAssignmentWhen(at, timeZone)}`;
}

/**
 * Build one outbound SMS / team_group body. Callers that must stay short
 * (multi-member group texts) can omit payAmountCents / detailsUrl.
 *
 * Address is carried as a single tappable Maps URL (D5-formatted once) rather
 * than a plain Address line plus a duplicate maps query.
 */
export function buildAssignmentMessage(input: AssignmentMessageInput): string {
  const jobName = input.serviceName.trim() || "Job";
  const lines: string[] = [HEADLINES[input.kind], jobName];

  lines.push(formatWhenBlock(input.scheduledAt, input.days, input.timeZone));

  const phone = input.customerPhone?.trim();
  lines.push(
    phone
      ? `Client: ${input.customerFirstName} · ${formatPhone(phone)}`
      : `Client: ${input.customerFirstName}`,
  );

  const scope = compactScopeLine(input.scopeLines, jobName);
  if (scope) lines.push(`Scope: ${scope}`);

  const notes = compactNotesLine(input.providerNotes);
  if (notes) lines.push(`Notes: ${notes}`);

  const showPay = shouldIncludeOwnPayInAssignmentMessage(input.crewPayVisibility);
  if (showPay) {
    const label = input.payLabel?.trim();
    if (label) {
      lines.push(`Pay: ${label}`);
    } else if (input.payAmountCents != null && input.payAmountCents >= 1) {
      lines.push(`Pay: ${formatPayDollars(input.payAmountCents)}`);
    }
  }

  const maps = buildAppleMapsLink(input.address);
  if (maps) lines.push(`Maps: ${maps}`);

  const details = input.detailsUrl?.trim();
  if (details) lines.push(`Details: ${details}`);

  if (input.kind === "assignment") {
    lines.push("");
    lines.push("Reply in this thread to coordinate with the team.");
  }

  return lines.join("\n");
}
