// Crew pay report for agent channels (Claude via MCP, Vinny over text via the
// comms internal API). Both channels read this one function so they answer
// "how much do I owe my crew" with the same numbers as Crew > Payroll: it is
// built on loadEarningsJobs + totalsFromJobs, the same code the payroll page's
// /api/crew/earnings route uses. Do not re-derive owed/paid anywhere else.

import { prisma } from "@/records/lib/prisma";
import type { CrewPaymentMethod } from "@/records/db/client";
import { addCalendarDays, formatCalendarDayLabel } from "@/records/lib/calendar/date-keys";
import { formatMoney } from "@/records/lib/format/money";
import { loadEarningsJobs, totalsFromJobs, type EarningsJobLine } from "@/records/lib/crew/earnings";
import { crewPaymentMethodLabel } from "@/records/lib/crew/payment-methods";
import { isInPayPeriod, jobDateKey, type PayPeriod } from "@/records/lib/crew/pay-period";
import { getZonedParts, resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

/** "outstanding" = everything still owed, any job date up to today. */
export type CrewPayWindow =
  | { kind: "outstanding" }
  | { kind: "range"; fromKey: string; toKey: string };

export type CrewPayLineState = "owed" | "paid" | "waiting_approval";

export type CrewPayLine = {
  dispatchId: string;
  jobId: string | null;
  jobDate: string;
  job: string;
  clientFirstName: string;
  amountCents: number;
  state: CrewPayLineState;
  paidAt: string | null;
  paymentMethod: CrewPaymentMethod | null;
};

export type CrewPayMember = {
  memberId: string;
  name: string;
  owedCents: number;
  paidCents: number;
  waitingCents: number;
  lines: CrewPayLine[];
};

export type CrewPayNotCountedLine = {
  dispatchId: string;
  memberId: string;
  memberName: string;
  jobId: string | null;
  jobDate: string;
  job: string;
  clientFirstName: string;
  amountCents: number;
};

export type CrewPayReport = {
  window: CrewPayWindow;
  /** Inclusive provider-local day keys. fromKey is null for outstanding. */
  fromKey: string | null;
  toKey: string;
  todayKey: string;
  memberQuery: string | null;
  /** Active crew the member filter matched (everyone when there is no filter). */
  matchedMembers: { id: string; name: string }[];
  members: CrewPayMember[];
  totals: { owedCents: number; paidCents: number; waitingCents: number };
  notCounted: CrewPayNotCountedLine[];
  notCountedCents: number;
};

/** Earliest job date the outstanding view looks at; older rows predate crew. */
const OUTSTANDING_FROM_KEY = "2000-01-01";
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today as a YYYY-MM-DD key in the provider's timezone (not the server's). */
export function providerTodayKey(timezone: string | null | undefined, now = new Date()): string {
  const p = getZonedParts(now, resolveProviderTimeZone(timezone));
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function isValidDateKey(value: string | null | undefined): value is string {
  return typeof value === "string" && DATE_KEY_RE.test(value);
}

function periodOf(fromKey: string, toKey: string): PayPeriod {
  return {
    fromKey,
    toKey,
    from: new Date(`${fromKey}T00:00:00.000Z`),
    to: new Date(`${toKey}T23:59:59.999Z`),
  };
}

/** Amount accepting a clock proposal would lock in (matches planPayrollReconcile). */
export function waitingAmountCents(job: EarningsJobLine): number {
  if (job.payType === "hourly" && job.proposedPayAmountCents != null) {
    return job.proposedPayAmountCents;
  }
  return job.payAmountCents;
}

function hasHours(job: EarningsJobLine): boolean {
  return [job.proposedHours, job.approvedHours, job.clockedHours].some((h) => h != null && h > 0);
}

/**
 * Pay waiting on the owner that they can approve and pay now: the work is
 * finished, nobody declined it, and a mid-day replacement row only counts when
 * it carries real hours. Assigning someone creates a proposed row up front, so
 * "proposed" alone would count jobs nobody has worked yet.
 */
export function isPayableWaiting(job: EarningsJobLine): boolean {
  if (job.hoursApprovalStatus !== "proposed" || job.payoutStatus !== "owed") return false;
  if (job.dispatchStatus === "declined") return false;
  if (job.crewJobStatus !== "completed") return false;
  if (job.dispatchStatus === "reassigned" && !hasHours(job)) return false;
  return true;
}

function lineState(job: EarningsJobLine): CrewPayLineState {
  if (job.hoursApprovalStatus === "proposed") return "waiting_approval";
  return job.payoutStatus === "paid" ? "paid" : "owed";
}

function toLine(job: EarningsJobLine): CrewPayLine {
  const state = lineState(job);
  return {
    dispatchId: job.dispatchId,
    jobId: job.bookingId,
    jobDate: job.jobDate,
    job: job.jobDescription.trim() || "Job",
    clientFirstName: job.clientFirstName.trim() || "Customer",
    amountCents: state === "waiting_approval" ? waitingAmountCents(job) : job.payAmountCents,
    state,
    paidAt: job.paidAt,
    paymentMethod: job.paymentMethod,
  };
}

/** Case-insensitive match on full name, or exact first name. */
export function crewNameMatches(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const full = name.trim().toLowerCase();
  if (full.includes(q)) return true;
  const first = full.split(/\s+/)[0] ?? "";
  return first === q;
}

export async function listActiveCrew(providerProfileId: string) {
  return prisma.crewMember.findMany({
    where: { providerProfileId, isActive: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Past jobs where the job itself is done but the crew dispatch was never marked
 * done. Payroll (and therefore this report) only counts finished dispatches, so
 * these are surfaced separately instead of silently reading as "owed nothing".
 */
async function loadNotCounted(input: {
  providerProfileId: string;
  members: { id: string; name: string }[];
  period: PayPeriod;
}): Promise<CrewPayNotCountedLine[]> {
  if (input.members.length === 0) return [];
  const names = new Map(input.members.map((m) => [m.id, m.name]));
  const rows = await prisma.crewDispatch.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      crewMemberId: { in: input.members.map((m) => m.id) },
      crewJobStatus: { not: "completed" },
      dispatchStatus: { notIn: ["declined", "reassigned"] },
      payoutStatus: "owed",
      booking: { status: { in: ["completed", "paid_out"] } },
    },
    select: {
      id: true,
      crewMemberId: true,
      bookingId: true,
      jobDescription: true,
      clientFirstName: true,
      scheduledAt: true,
      payType: true,
      payAmountCents: true,
      proposedPayAmountCents: true,
      jobDay: { select: { startsAt: true } },
    },
    orderBy: { scheduledAt: "asc" },
  });
  return (
    rows
      .map((row) => ({
        dispatchId: row.id,
        memberId: row.crewMemberId,
        memberName: names.get(row.crewMemberId) ?? "Crew",
        jobId: row.bookingId,
        jobDate: jobDateKey({
          jobDayStartsAt: row.jobDay?.startsAt ?? null,
          scheduledAt: row.scheduledAt,
        }),
        job: row.jobDescription.trim() || "Job",
        clientFirstName: row.clientFirstName.trim() || "Customer",
        amountCents:
          row.payType === "hourly" && row.proposedPayAmountCents != null
            ? row.proposedPayAmountCents
            : row.payAmountCents,
      }))
      // A $0 dispatch owes nothing even once marked done; listing it is noise.
      .filter((row) => row.amountCents > 0 && isInPayPeriod(row.jobDate, input.period))
      .sort((a, b) => (a.jobDate < b.jobDate ? -1 : a.jobDate > b.jobDate ? 1 : 0))
  );
}

export async function buildCrewPayReport(input: {
  providerProfileId: string;
  timezone: string | null | undefined;
  window: CrewPayWindow;
  memberId?: string | null;
  memberName?: string | null;
  now?: Date;
}): Promise<CrewPayReport> {
  const todayKey = providerTodayKey(input.timezone, input.now);
  const outstanding = input.window.kind === "outstanding";
  const fromKey =
    input.window.kind === "range"
      ? input.window.fromKey <= input.window.toKey
        ? input.window.fromKey
        : input.window.toKey
      : OUTSTANDING_FROM_KEY;
  const toKey =
    input.window.kind === "range"
      ? input.window.fromKey <= input.window.toKey
        ? input.window.toKey
        : input.window.fromKey
      : todayKey;
  const period = periodOf(fromKey, toKey);

  const memberQuery = input.memberName?.trim() || null;
  const active = await listActiveCrew(input.providerProfileId);
  const members = active.filter((m) => {
    if (input.memberId) return m.id === input.memberId;
    return memberQuery ? crewNameMatches(m.name, memberQuery) : true;
  });

  const [jobs, notCounted] = await Promise.all([
    members.length === 0
      ? Promise.resolve([] as EarningsJobLine[])
      : loadEarningsJobs({
          providerProfileId: input.providerProfileId,
          memberIds: members.map((m) => m.id),
          period,
          status: "all",
        }),
    loadNotCounted({
      providerProfileId: input.providerProfileId,
      members,
      period: periodOf(fromKey, toKey < todayKey ? toKey : todayKey),
    }),
  ]);

  const byMember = new Map<string, EarningsJobLine[]>();
  for (const job of jobs) {
    // Unapproved pay only shows as "needs your OK" once the work is done.
    // Finished bookings whose crew part was never marked done are listed in
    // notCounted instead; jobs nobody has worked yet are left out.
    if (job.hoursApprovalStatus === "proposed" && !isPayableWaiting(job)) continue;
    if (outstanding && job.payoutStatus === "paid") continue;
    const list = byMember.get(job.crewMemberId) ?? [];
    list.push(job);
    byMember.set(job.crewMemberId, list);
  }

  const reportMembers: CrewPayMember[] = [];
  for (const member of members) {
    const memberJobs = byMember.get(member.id) ?? [];
    if (memberJobs.length === 0) continue;
    const totals = totalsFromJobs(memberJobs);
    const waitingCents = memberJobs
      .filter(isPayableWaiting)
      .reduce((sum, job) => sum + waitingAmountCents(job), 0);
    reportMembers.push({
      memberId: member.id,
      name: member.name,
      owedCents: totals.totalOwedCents,
      paidCents: totals.totalPaidCents,
      waitingCents,
      lines: memberJobs.map(toLine),
    });
  }

  return {
    window: input.window,
    fromKey: outstanding ? null : fromKey,
    toKey,
    todayKey,
    memberQuery,
    matchedMembers: members,
    members: reportMembers,
    totals: {
      owedCents: reportMembers.reduce((s, m) => s + m.owedCents, 0),
      paidCents: reportMembers.reduce((s, m) => s + m.paidCents, 0),
      waitingCents: reportMembers.reduce((s, m) => s + m.waitingCents, 0),
    },
    notCounted,
    notCountedCents: notCounted.reduce((s, l) => s + l.amountCents, 0),
  };
}

/* ------------------------------------------------------------------ text */

function dayLabel(key: string): string {
  return formatCalendarDayLabel(key, { month: "short", day: "numeric" });
}

function windowLabel(report: CrewPayReport): string {
  if (report.fromKey === null) return "everything still owed";
  if (report.fromKey === report.toKey) return dayLabel(report.fromKey);
  return `${dayLabel(report.fromKey)} to ${dayLabel(report.toKey)}`;
}

function lineText(line: CrewPayLine): string {
  const base = `${dayLabel(line.jobDate)} ${line.job} for ${line.clientFirstName}: ${formatMoney(line.amountCents)}`;
  if (line.state === "waiting_approval") return `${base}, needs your OK`;
  if (line.state === "paid") {
    const how = line.paymentMethod ? ` by ${crewPaymentMethodLabel(line.paymentMethod)}` : "";
    return `${base}, paid${how}`;
  }
  return `${base}, owed`;
}

/** Max job lines printed per person; totals always include every job. */
export const CREW_PAY_TEXT_LINES_PER_MEMBER = 8;

/**
 * Plain, short text both channels show the owner. Written for SMS: no
 * markdown, no em dashes, one fact per line.
 */
export function formatCrewPayReportText(report: CrewPayReport): string {
  const out: string[] = [];
  const outstanding = report.fromKey === null;

  if (report.memberQuery && report.matchedMembers.length === 0) {
    return `No active crew member matches "${report.memberQuery}".`;
  }
  const target =
    report.memberQuery && report.matchedMembers.length > 0
      ? report.matchedMembers.map((m) => m.name).join(" and ")
      : "your crew";

  if (report.members.length === 0 && report.notCounted.length === 0) {
    return outstanding
      ? `You don't owe ${target} anything right now.`
      : `No crew pay for ${target === "your crew" ? "anyone" : target}, ${windowLabel(report)}.`;
  }

  if (outstanding) {
    out.push(
      report.totals.owedCents > 0
        ? `You owe ${target} ${formatMoney(report.totals.owedCents)}.`
        : `You don't owe ${target} anything approved yet.`,
    );
  } else {
    const label = target === "your crew" ? "Crew pay" : `Pay for ${target}`;
    out.push(
      `${label}, ${windowLabel(report)}: ${formatMoney(report.totals.owedCents)} owed, ${formatMoney(report.totals.paidCents)} paid.`,
    );
  }
  if (report.totals.waitingCents > 0) {
    out.push(
      `${formatMoney(report.totals.waitingCents)} more needs you to approve the hours before it counts as owed.`,
    );
  }

  for (const member of report.members) {
    const bits = [`${formatMoney(member.owedCents)} owed`];
    if (!outstanding) bits.push(`${formatMoney(member.paidCents)} paid`);
    if (member.waitingCents > 0) bits.push(`${formatMoney(member.waitingCents)} needs your OK`);
    out.push("");
    out.push(`${member.name}: ${bits.join(", ")}`);
    for (const line of member.lines.slice(0, CREW_PAY_TEXT_LINES_PER_MEMBER)) {
      out.push(`- ${lineText(line)}`);
    }
    const extra = member.lines.length - CREW_PAY_TEXT_LINES_PER_MEMBER;
    if (extra > 0) out.push(`- plus ${extra} more job${extra === 1 ? "" : "s"}`);
  }

  if (report.notCounted.length > 0) {
    const n = report.notCounted.length;
    out.push("");
    out.push(
      `Not counted yet: ${n} finished job${n === 1 ? "" : "s"} (${formatMoney(report.notCountedCents)}) where the crew part was never marked done, so payroll skips ${n === 1 ? "it" : "them"}:`,
    );
    for (const line of report.notCounted.slice(0, CREW_PAY_TEXT_LINES_PER_MEMBER)) {
      out.push(
        `- ${line.memberName}, ${dayLabel(line.jobDate)} ${line.job} for ${line.clientFirstName}: ${formatMoney(line.amountCents)}`,
      );
    }
    const extra = n - CREW_PAY_TEXT_LINES_PER_MEMBER;
    if (extra > 0) out.push(`- plus ${extra} more`);
  }

  return out.join("\n");
}

/** Named windows both channels accept, so "this week" means the same thing everywhere. */
export const CREW_PAY_PRESETS = [
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "last_30_days",
] as const;

export type CrewPayPreset = (typeof CREW_PAY_PRESETS)[number];

function weekdayMonday0(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const day = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay(); // 0=Sun
  return (day + 6) % 7;
}

/** Inclusive day keys for a named window ending on (or before) todayKey. Weeks start Monday. */
export function presetPayWindow(preset: CrewPayPreset, todayKey: string): CrewPayWindow {
  const monday = addCalendarDays(todayKey, -weekdayMonday0(todayKey));
  const firstOfMonth = `${todayKey.slice(0, 8)}01`;
  switch (preset) {
    case "this_week":
      return { kind: "range", fromKey: monday, toKey: todayKey };
    case "last_week":
      return {
        kind: "range",
        fromKey: addCalendarDays(monday, -7),
        toKey: addCalendarDays(monday, -1),
      };
    case "this_month":
      return { kind: "range", fromKey: firstOfMonth, toKey: todayKey };
    case "last_month": {
      const lastDay = addCalendarDays(firstOfMonth, -1);
      return { kind: "range", fromKey: `${lastDay.slice(0, 8)}01`, toKey: lastDay };
    }
    case "last_30_days":
      return { kind: "range", fromKey: addCalendarDays(todayKey, -29), toKey: todayKey };
  }
}

export type CrewPayWindowName = "outstanding" | "range" | CrewPayPreset;

export const CREW_PAY_WINDOW_NAMES = ["outstanding", ...CREW_PAY_PRESETS, "range"] as const;

/** Turn a channel's window arguments into a CrewPayWindow, or a plain error. */
export function resolveCrewPayWindow(input: {
  window?: CrewPayWindowName | null;
  from?: string | null;
  to?: string | null;
  timezone: string | null | undefined;
  now?: Date;
}): CrewPayWindow | { error: string } {
  const name = input.window ?? "outstanding";
  if (name === "outstanding") return { kind: "outstanding" };
  const todayKey = providerTodayKey(input.timezone, input.now);
  if (name !== "range") return presetPayWindow(name, todayKey);
  if (!isValidDateKey(input.from)) return { error: "A date range needs from as YYYY-MM-DD." };
  if (input.to != null && !isValidDateKey(input.to)) return { error: "to must be YYYY-MM-DD." };
  return { kind: "range", fromKey: input.from, toKey: input.to ?? todayKey };
}
