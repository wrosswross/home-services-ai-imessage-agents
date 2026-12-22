// Add or remove crew on one job. The job sheet route (/api/jobs/[id]/crew),
// Claude (MCP) and Vinny over text (comms internal API) all call these, so a
// crew change made anywhere creates the same dispatches, pay snapshot,
// notifications and cleanup.

import { prisma } from "@/records/lib/prisma";
import {
  assignCrewToBooking,
  isCrewAssignmentBackfill,
  loadDispatchDays,
  notifyJobCrewAssignment,
  type AssignResult,
  type BookingForDispatch,
  type CrewPayOverride,
  type MemberForDispatch,
} from "@/records/lib/crew/assign-to-booking";
import { deleteCrewPayExpense } from "@/records/lib/crew/expense";
import { isProviderWallClockPast } from "@/records/lib/calendar/wall-clock";

export const JOB_CREW_BOOKING_SELECT = {
  id: true,
  providerProfileId: true,
  scheduledAt: true,
  estimatedDurationMin: true,
  customerName: true,
  customerPhone: true,
  customerNotes: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zip: true,
  quotedAmountCents: true,
  totalChargedCents: true,
  providerService: { select: { name: true } },
  serviceOffering: {
    select: { serviceCategory: { select: { name: true } } },
  },
  bookingSubservices: {
    select: {
      quantity: true,
      subservice: { select: { name: true, sortOrder: true } },
    },
  },
} as const;

type BookingRow = {
  providerProfileId: string;
  scheduledAt: Date;
  estimatedDurationMin: number | null;
  customerName: string | null;
  customerPhone: string | null;
  customerNotes: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
  quotedAmountCents: number | null;
  totalChargedCents: number | null;
  providerService: { name: string } | null;
  serviceOffering: { serviceCategory: { name: string } | null } | null;
  bookingSubservices: Array<{
    quantity: number;
    subservice: { name: string; sortOrder: number };
  }>;
};

function formatScopeLine(name: string, quantity: number): string {
  const qty = Number.isFinite(quantity) && quantity > 0 && quantity !== 1 ? ` × ${quantity}` : "";
  return `${name}${qty}`;
}

export function toBookingForDispatch(b: BookingRow): BookingForDispatch {
  const serviceName = b.providerService?.name ?? b.serviceOffering?.serviceCategory?.name ?? null;
  const scopeLines: string[] = [];
  if (serviceName?.trim()) scopeLines.push(serviceName.trim());
  const subs = [...b.bookingSubservices].sort(
    (a, bSub) => a.subservice.sortOrder - bSub.subservice.sortOrder,
  );
  for (const row of subs) {
    const name = row.subservice.name.trim();
    if (!name) continue;
    scopeLines.push(formatScopeLine(name, row.quantity));
  }
  return {
    scheduledAt: b.scheduledAt,
    estimatedDurationMin: b.estimatedDurationMin,
    customerName: b.customerName,
    customerPhone: b.customerPhone,
    customerNotes: b.customerNotes,
    serviceName,
    scopeLines,
    // Calendar/job "notes" field is what the provider wants crew to see.
    providerNotes: b.customerNotes,
    addressLine1: b.addressLine1,
    addressLine2: b.addressLine2,
    city: b.city,
    state: b.state,
    zip: b.zip,
    quotedAmountCents: b.quotedAmountCents,
    totalChargedCents: b.totalChargedCents,
  };
}

function toMemberForDispatch(member: {
  id: string;
  name: string;
  phone: string | null;
  defaultPayType: MemberForDispatch["defaultPayType"];
  defaultRateCents: number | null;
  defaultRatePct: { toString(): string } | number | null;
  unitLabel: string | null;
}): MemberForDispatch {
  return {
    id: member.id,
    name: member.name,
    phone: member.phone,
    defaultPayType: member.defaultPayType,
    defaultRateCents: member.defaultRateCents,
    defaultRatePct: member.defaultRatePct != null ? Number(member.defaultRatePct) : null,
    unitLabel: member.unitLabel,
  };
}

export type AssignCrewToJobResult =
  | { ok: false; status: 403 | 404; error: string }
  | {
      ok: true;
      /** Single-member calls keep the historical one-AssignResult shape. */
      batch: boolean;
      results: AssignResult[];
      notified: boolean;
      created: boolean;
    };

/**
 * Put one or more crew members on a job. Batch assigns create every dispatch
 * first, then send one booking-scoped team_group text for the set. Callers must
 * have checked the plan's crew feature.
 */
export async function assignCrewMembersToJob(input: {
  providerProfileId: string;
  bookingId: string;
  crewMemberIds: string[];
  payOverride?: CrewPayOverride;
  jobDayId?: string;
}): Promise<AssignCrewToJobResult> {
  const { providerProfileId, bookingId } = input;
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: JOB_CREW_BOOKING_SELECT,
  });
  if (!booking) return { ok: false, status: 404, error: "Job not found" };
  if (booking.providerProfileId !== providerProfileId) {
    return { ok: false, status: 403, error: "You do not have access to this job" };
  }

  const memberIds = [...new Set(input.crewMemberIds)];
  const memberRows = await prisma.crewMember.findMany({
    where: { id: { in: memberIds }, providerProfileId, isActive: true },
    select: {
      id: true,
      name: true,
      phone: true,
      defaultPayType: true,
      defaultRateCents: true,
      defaultRatePct: true,
      unitLabel: true,
    },
  });
  if (memberRows.length !== memberIds.length) {
    return { ok: false, status: 404, error: "Crew member not found" };
  }

  const providerUser = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { user: { select: { phone: true } } },
  });
  const providerPhone = providerUser?.user.phone ?? null;
  const bookingForDispatch = toBookingForDispatch(booking);

  const batch = memberIds.length > 1;
  const results: AssignResult[] = [];
  const newlyAssigned: MemberForDispatch[] = [];
  const dispatchIdsByMember = new Map<string, string[]>();
  const membersById = new Map(memberRows.map((row) => [row.id, row]));

  for (const memberId of memberIds) {
    const row = membersById.get(memberId);
    if (!row) return { ok: false, status: 404, error: "Crew member not found" };
    const member = toMemberForDispatch(row);
    const result = await assignCrewToBooking({
      providerProfileId,
      bookingId,
      booking: bookingForDispatch,
      member,
      providerPhone,
      payOverride: input.payOverride,
      jobDayId: input.jobDayId,
      skipNotify: batch,
    });
    results.push(result);
    if (result.status === "ok") {
      newlyAssigned.push(member);
      dispatchIdsByMember.set(member.id, result.dispatchIds);
    }
  }

  let notified = results.some((r) => r.notified);
  // Past jobs use the backfill path inside assignCrewToBooking (pay only).
  // Do not open a team_group for a finished job even on batch assign.
  const isBackfill = isCrewAssignmentBackfill(booking.scheduledAt);
  if (batch && newlyAssigned.length > 0 && !isBackfill) {
    const days = await loadDispatchDays(bookingId, bookingForDispatch);
    const scopedDays = input.jobDayId ? days.filter((d) => d.id === input.jobDayId) : days;
    const primaryResult = results.find((r) => r.status === "ok");
    notified = await notifyJobCrewAssignment({
      providerProfileId,
      bookingId,
      booking: bookingForDispatch,
      members: newlyAssigned,
      days: scopedDays.length > 0 ? scopedDays : days,
      dispatchIdsByMember,
      providerPhone,
      // Multi-member: pay omitted inside notify (per-person amounts differ).
      payAmountCents: newlyAssigned.length === 1 ? (primaryResult?.payAmountCents ?? null) : null,
      detailsToken: primaryResult?.detailsToken ?? null,
    });
    for (const r of results) {
      if (r.status === "ok") r.notified = notified;
    }
  }

  return {
    ok: true,
    batch,
    results,
    notified,
    created: results.some((r) => r.status === "ok"),
  };
}

export type RemoveCrewFromJobResult =
  | { ok: false; status: 403 | 404 | 409; error: string }
  | { ok: true; removed: number };

/** Booking states where the work is done (or in dispute), so crew pay is real. */
const DONE_BOOKING_STATUSES = new Set(["completed", "confirmed", "paid_out", "disputed"]);

export type RemovalCheckDispatch = {
  payoutStatus: "owed" | "paid";
  crewJobStatus: string;
  dispatchStatus: string;
  hoursApprovalStatus: string | null;
  hoursSource: string | null;
  proposedHours: unknown;
  _count: { photos: number; executionSessions: number };
};

export const REMOVAL_CHECK_SELECT = {
  payoutStatus: true,
  crewJobStatus: true,
  dispatchStatus: true,
  hoursApprovalStatus: true,
  hoursSource: true,
  proposedHours: true,
  _count: { select: { photos: true, executionSessions: true } },
} as const;

/**
 * Why removing this person would lose pay or job history, or null when it is
 * safe. Agent channels refuse on any reason: deleting the dispatch also drops
 * its photos and unlinks clock sessions, so pending pay would vanish. Only a
 * crew member who has not started an upcoming job can be taken off by chat.
 */
export function crewRemovalBlocker(input: {
  dispatches: RemovalCheckDispatch[];
  booking: { status: string; scheduledAt: Date };
  timezone: string | null | undefined;
  now?: Date;
}): string | null {
  const { dispatches, booking } = input;
  if (dispatches.some((d) => d.payoutStatus === "paid")) return "they were already paid for it";
  if (dispatches.some((d) => d.dispatchStatus === "reassigned")) {
    return "they were replaced partway through, and that record keeps their time";
  }
  if (dispatches.some((d) => d.crewJobStatus !== "not_started")) {
    return "they already started or finished it";
  }
  if (
    dispatches.some(
      (d) =>
        d.hoursApprovalStatus === "accepted" ||
        d.hoursApprovalStatus === "overridden" ||
        d.hoursApprovalStatus === "locked",
    )
  ) {
    return "their hours on it are already approved";
  }
  if (
    dispatches.some(
      (d) => d.proposedHours != null || d.hoursSource != null || d._count.executionSessions > 0,
    )
  ) {
    return "they have clocked time on it";
  }
  if (dispatches.some((d) => d._count.photos > 0)) return "they added job photos to it";
  if (DONE_BOOKING_STATUSES.has(booking.status)) return "the job is already done";
  if (isProviderWallClockPast(booking.scheduledAt, input.timezone, input.now)) {
    return "the job already happened";
  }
  return null;
}

/**
 * Take a crew member off a job: deletes their dispatches for it plus the
 * dependent rows, in one transaction. The auto-created crew-pay expense goes
 * too, unless that dispatch was already paid: then the money really went out,
 * so the cost stays on P&L. (The job form's crew list calls this without
 * checking the response, so refusing would silently keep the person on the
 * job; keeping the paid cost is the safer match for that flow.)
 *
 * keepPayHistory (agent channels) refuses whenever crewRemovalBlocker finds a
 * reason, so a chat message can never erase pay or job history. The job form
 * keeps its existing behavior.
 */
export async function removeCrewMemberFromJob(input: {
  providerProfileId: string;
  bookingId: string;
  crewMemberId: string;
  keepPayHistory?: boolean;
  now?: Date;
}): Promise<RemoveCrewFromJobResult> {
  const { providerProfileId, bookingId, crewMemberId } = input;
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      providerProfileId: true,
      status: true,
      scheduledAt: true,
      providerProfile: { select: { timezone: true } },
    },
  });
  if (!booking) return { ok: false, status: 404, error: "Job not found" };
  if (booking.providerProfileId !== providerProfileId) {
    return { ok: false, status: 403, error: "You do not have access to this job" };
  }

  return prisma.$transaction(async (tx): Promise<RemoveCrewFromJobResult> => {
    const dispatches = await tx.crewDispatch.findMany({
      where: { providerProfileId, bookingId, crewMemberId },
      select: { id: true, bookingId: true, ...REMOVAL_CHECK_SELECT },
    });

    if (input.keepPayHistory) {
      const reason = crewRemovalBlocker({
        dispatches,
        booking,
        timezone: booking.providerProfile?.timezone ?? null,
        now: input.now,
      });
      if (reason) {
        return {
          ok: false,
          status: 409,
          error: `This crew member can't be taken off here because ${reason}. Change it in Village so pay history stays right.`,
        };
      }
    }

    const dispatchIds = dispatches.map((d) => d.id);
    if (dispatchIds.length > 0) {
      for (const d of dispatches) {
        if (d.payoutStatus === "paid") continue;
        await deleteCrewPayExpense(
          { providerProfileId, bookingId: d.bookingId, dispatchId: d.id },
          tx,
        );
      }
      // Clean up dependent rows first so the delete can't trip a FK constraint.
      await tx.crewDispatchAssignment.deleteMany({
        where: { dispatchId: { in: dispatchIds } },
      });
      await tx.crewDispatchPhoto.deleteMany({
        where: { crewDispatchId: { in: dispatchIds } },
      });
      await tx.crewDispatch.deleteMany({
        where: { id: { in: dispatchIds } },
      });
    }

    return { ok: true, removed: dispatchIds.length };
  });
}
