// Who is on which upcoming job, for agent channels. Claude (MCP) and Vinny
// over text both read this so they list the same crew per job, and both use
// findJobsForCrewChange to turn "the Smith job Saturday" into one booking.

import type { DispatchStatus } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { addCalendarDays } from "@/records/lib/calendar/date-keys";
import { formatBookingDateTimeLabel, providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import { crewNameMatches, listActiveCrew, providerTodayKey } from "@/records/lib/crew/payroll-report";

/** Booking states that still need crew. */
export const OPEN_JOB_STATUSES = [
  "requested",
  "accepted",
  "escrow_funded",
  "in_progress",
  "confirmed",
] as const;

export type CrewOnJob = {
  memberId: string;
  name: string;
  status: DispatchStatus;
  /** Plain words for the dispatch state, e.g. "confirmed". */
  statusLabel: string;
};

export type JobCrewRow = {
  jobId: string;
  /** Stored wall-clock instant (see src/lib/calendar/wall-clock.ts). */
  scheduledAt: Date;
  whenLabel: string;
  dateKey: string;
  customerName: string;
  service: string;
  status: string;
  crew: CrewOnJob[];
};

export function dispatchStatusLabel(status: DispatchStatus): string {
  switch (status) {
    case "sent":
      return "asked, no answer yet";
    case "accepted":
      return "confirmed";
    case "declined":
      return "said no";
    case "en_route":
      return "on the way";
    case "off":
      return "off";
    case "reassigned":
      return "replaced";
    default:
      return status;
  }
}

const JOB_SELECT = {
  id: true,
  scheduledAt: true,
  status: true,
  customerName: true,
  providerService: { select: { name: true } },
  serviceOffering: { select: { serviceCategory: { select: { name: true } } } },
  crewDispatches: {
    where: { dispatchStatus: { not: "reassigned" as const } },
    select: {
      crewMemberId: true,
      dispatchStatus: true,
      jobDayId: true,
      crewMember: { select: { name: true } },
    },
    orderBy: { createdAt: "asc" as const },
  },
} as const;

type JobRow = {
  id: string;
  scheduledAt: Date;
  status: string;
  customerName: string | null;
  providerService: { name: string } | null;
  serviceOffering: { serviceCategory: { name: string } | null } | null;
  crewDispatches: Array<{
    crewMemberId: string;
    dispatchStatus: DispatchStatus;
    crewMember: { name: string };
  }>;
};

/** Lower-case words, so "Ann" matches "Ann Lee" but never "Joanne". */
function nameWords(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .filter(Boolean);
}

/** Every word the owner typed is a whole word of the customer's name (first, last or full). */
export function customerNameMatches(customerName: string, query: string): boolean {
  const want = nameWords(query);
  if (want.length === 0) return true;
  const have = new Set(nameWords(customerName));
  return want.every((w) => have.has(w));
}

/** Booking names can carry a thread suffix like "Ann <> Avery's Co"; drop it. */
function cleanCustomerName(name: string | null): string {
  return (name ?? "").replace(/\s*<>\s*.*$/u, "").trim() || "Customer";
}

function toRow(job: JobRow, timezone: string | null | undefined): JobCrewRow {
  // Multi-day jobs have one dispatch per day; show each person once.
  const seen = new Map<string, CrewOnJob>();
  for (const d of job.crewDispatches) {
    const existing = seen.get(d.crewMemberId);
    // A live dispatch wins over a declined one for the same person.
    if (existing && existing.status !== "declined") continue;
    seen.set(d.crewMemberId, {
      memberId: d.crewMemberId,
      name: d.crewMember.name,
      status: d.dispatchStatus,
      statusLabel: dispatchStatusLabel(d.dispatchStatus),
    });
  }
  return {
    jobId: job.id,
    scheduledAt: job.scheduledAt,
    whenLabel: formatBookingDateTimeLabel(job.scheduledAt, timezone),
    dateKey: job.scheduledAt.toISOString().slice(0, 10),
    customerName: cleanCustomerName(job.customerName),
    service: job.providerService?.name ?? job.serviceOffering?.serviceCategory?.name ?? "Job",
    status: job.status,
    crew: [...seen.values()],
  };
}

export type JobCrewSchedule = {
  fromKey: string;
  toKey: string;
  memberQuery: string | null;
  matchedMembers: { id: string; name: string }[];
  jobs: JobCrewRow[];
  unstaffedCount: number;
};

export async function listUpcomingJobCrew(input: {
  providerProfileId: string;
  timezone: string | null | undefined;
  days?: number;
  memberId?: string | null;
  memberName?: string | null;
  now?: Date;
}): Promise<JobCrewSchedule> {
  const now = input.now ?? new Date();
  const days = Math.min(Math.max(input.days ?? 14, 1), 31);
  const fromKey = providerTodayKey(input.timezone, now);
  const toKey = addCalendarDays(fromKey, days - 1);
  // scheduledAt stores provider wall-clock digits; compare like for like.
  const wallNow = providerInstantToWallClock(now, input.timezone);

  const memberQuery = input.memberName?.trim() || null;
  const active = await listActiveCrew(input.providerProfileId);
  const matched = active.filter((m) => {
    if (input.memberId) return m.id === input.memberId;
    return memberQuery ? crewNameMatches(m.name, memberQuery) : true;
  });
  const filtering = Boolean(input.memberId || memberQuery);

  const rows = await prisma.booking.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      status: { in: [...OPEN_JOB_STATUSES] },
      scheduledAt: { gte: wallNow, lte: new Date(`${toKey}T23:59:59.999Z`) },
      ...(filtering
        ? {
            crewDispatches: {
              some: {
                crewMemberId: { in: matched.map((m) => m.id) },
                dispatchStatus: { notIn: ["declined", "reassigned"] },
              },
            },
          }
        : {}),
    },
    select: JOB_SELECT,
    orderBy: { scheduledAt: "asc" },
    take: 50,
  });

  const jobs = rows.map((row) => toRow(row as JobRow, input.timezone));
  return {
    fromKey,
    toKey,
    memberQuery,
    matchedMembers: matched,
    jobs,
    unstaffedCount: jobs.filter((j) => j.crew.filter((c) => c.status !== "declined").length === 0)
      .length,
  };
}

/** Short text both channels show the owner. SMS-safe: no markdown or em dashes. */
export function formatJobCrewScheduleText(schedule: JobCrewSchedule): string {
  if (schedule.memberQuery && schedule.matchedMembers.length === 0) {
    return `No active crew member matches "${schedule.memberQuery}".`;
  }
  if (schedule.jobs.length === 0) {
    return schedule.memberQuery
      ? `${schedule.matchedMembers.map((m) => m.name).join(" and ")} has no upcoming jobs.`
      : "No upcoming jobs.";
  }
  const lines: string[] = [];
  for (const job of schedule.jobs) {
    const crew = job.crew.length
      ? job.crew.map((c) => `${c.name} (${c.statusLabel})`).join(", ")
      : "no crew yet";
    lines.push(`${job.whenLabel}: ${job.service} for ${job.customerName}. Crew: ${crew}`);
  }
  if (!schedule.memberQuery && schedule.unstaffedCount > 0) {
    lines.push("");
    lines.push(
      `${schedule.unstaffedCount} job${schedule.unstaffedCount === 1 ? " has" : "s have"} no crew yet.`,
    );
  }
  return lines.join("\n");
}

/**
 * Resolve the job a crew change is about. Pass jobId when known; otherwise a
 * customer name and optional YYYY-MM-DD day. Never guesses between matches.
 */
export async function findJobsForCrewChange(input: {
  providerProfileId: string;
  timezone: string | null | undefined;
  jobId?: string | null;
  customerName?: string | null;
  dateKey?: string | null;
  now?: Date;
}): Promise<JobCrewRow[]> {
  if (input.jobId) {
    const row = await prisma.booking.findFirst({
      where: { id: input.jobId, providerProfileId: input.providerProfileId },
      select: JOB_SELECT,
    });
    return row ? [toRow(row as JobRow, input.timezone)] : [];
  }

  const name = input.customerName?.trim();
  if (!name && !input.dateKey) return [];
  const now = input.now ?? new Date();
  const range = input.dateKey
    ? {
        gte: new Date(`${input.dateKey}T00:00:00.000Z`),
        lte: new Date(`${input.dateKey}T23:59:59.999Z`),
      }
    : {
        gte: providerInstantToWallClock(now, input.timezone),
        lte: new Date(
          `${addCalendarDays(providerTodayKey(input.timezone, now), 30)}T23:59:59.999Z`,
        ),
      };

  const rows = await prisma.booking.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      status: { not: "cancelled" },
      scheduledAt: range,
      // Substring prefilter in SQL; whole-word match below so "Ann" never
      // picks Joanne's job.
      ...(name
        ? { customerName: { contains: name.split(/\s+/)[0], mode: "insensitive" as const } }
        : {}),
    },
    select: JOB_SELECT,
    orderBy: { scheduledAt: "asc" },
    take: 50,
  });
  return rows
    .filter((row) => !name || customerNameMatches(cleanCustomerName(row.customerName), name))
    .slice(0, 10)
    .map((row) => toRow(row as JobRow, input.timezone));
}
