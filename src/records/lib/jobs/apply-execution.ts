import type { Prisma } from "@/records/db/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/records/lib/prisma";
import { ensureDraftInvoiceForCompletedBooking } from "@/records/lib/invoices/ensure-draft-invoice-for-completed-booking";
import { applyReviewIntentAfterComplete } from "@/records/lib/reviews/apply-review-intent-after-complete";
import { captureException } from "@/records/lib/server/observability";
import { resolveEffectiveClockEnabled } from "@/records/lib/jobs/clock-policy";
import {
  actorKey,
  applyExecutionAction,
  crewJobStatusFromExecution,
  ExecutionTransitionError,
  isClockExecutionAction,
  sessionActorKey,
  type ExecutionAction,
  type ExecutionActorKind,
  type ExecutionSessionSnapshot,
  type JobDayTimerSnapshot,
} from "@/records/lib/jobs/execution-state";
import { proposedHourlyFromClockMs, snapshotHourlyRateCents } from "@/records/lib/jobs/proposed-hours";
import {
  ACTIVE_DISPATCH_STATUS_FILTER,
  isActiveDispatchStatus,
  selectNewestActiveDispatch,
} from "@/records/lib/crew/dispatch-status";
import {
  persistBookingStart,
  shouldPersistBookingStart,
} from "@/records/lib/jobs/booking-start-status";
import { dateKeyInTimeZone, wallClockDateKey } from "@/records/lib/jobs/provider-date-key";

type TxClient = Prisma.TransactionClient;

export type SafeJobDayChoice = {
  jobDayId: string;
  startsAt: string;
  serviceLabel: string;
  customerFirstName: string;
};

export type ApplyExecutionInput = {
  providerProfileId: string;
  jobDayId: string;
  actorKind: ExecutionActorKind;
  actorId: string;
  actorIsProvider: boolean;
  action: ExecutionAction;
  idempotencyKey: string;
  issue?: { reason: string; notes?: string | null };
  crewDispatchId?: string | null;
  crewMemberId?: string | null;
  now?: Date;
  requestReview?: boolean;
};

export type ApplyExecutionOutput = {
  jobDayId: string;
  bookingId: string;
  executionStatus: JobDayTimerSnapshot["status"];
  clockEnabled: boolean;
  completedJobDay: boolean;
  completedBooking: boolean;
  replayed: boolean;
};

export class JobDayNotFoundError extends Error {
  readonly status = 404 as const;
  readonly messageKey = "ApiErrors.jobs.notFound";
  constructor() {
    super("Job not found");
    this.name = "JobDayNotFoundError";
  }
}

export class JobDayForbiddenError extends Error {
  readonly status = 403 as const;
  readonly messageKey = "ApiErrors.jobs.noAccess";
  constructor() {
    super("You do not have access to this job");
    this.name = "JobDayForbiddenError";
  }
}

export class JobDayNotAssignedError extends Error {
  readonly status = 403 as const;
  readonly messageKey = "ApiErrors.jobs.notAssigned";
  constructor() {
    super("You are not assigned to this job");
    this.name = "JobDayNotAssignedError";
  }
}

export class ExecutionIdempotencyConflictError extends Error {
  readonly status = 409 as const;
  readonly messageKey = "ApiErrors.jobs.idempotencyConflict";
  constructor() {
    super("This request was already used for a different job or action.");
    this.name = "ExecutionIdempotencyConflictError";
  }
}

/** Bookings that must not remain legal crew execution targets. */
export const CREW_EXECUTION_TERMINAL_BOOKING_STATUSES = [
  "cancelled",
  "completed",
  "paid_out",
] as const;

function isTerminalCrewBookingStatus(status: string): boolean {
  return (CREW_EXECUTION_TERMINAL_BOOKING_STATUSES as readonly string[]).includes(status);
}

/**
 * Today-scheduled JobDays stay in the crew picker. Already running or paused
 * overnight work stays resolvable after local midnight until it is closed.
 */
export function isResolvableCrewJobDay(
  day: { startsAt: Date; executionStatus: string },
  todayKey: string,
): boolean {
  if (day.executionStatus === "active" || day.executionStatus === "paused") return true;
  return wallClockDateKey(day.startsAt) === todayKey;
}

function currentAssigneeKeys(
  providerProfileId: string,
  dispatches: Array<{ dispatchStatus: string; crewMemberId: string }>,
): string[] {
  const active = dispatches.filter((dispatch) => isActiveDispatchStatus(dispatch.dispatchStatus));
  if (active.length === 0) return [actorKey("owner", providerProfileId)];
  return active.map((dispatch) => actorKey("crew", dispatch.crewMemberId));
}

function toSessionSnapshot(row: {
  id: string;
  actorKind: ExecutionActorKind;
  actorId: string;
  status: ExecutionSessionSnapshot["status"];
  accumulatedActiveMs: number;
  runningStartedAt: Date | null;
  startedAt: Date;
}): ExecutionSessionSnapshot {
  return {
    id: row.id,
    actorKind: row.actorKind,
    actorId: row.actorId,
    status: row.status,
    accumulatedActiveMs: row.accumulatedActiveMs,
    runningStartedAt: row.runningStartedAt,
    startedAt: row.startedAt,
  };
}

async function maybeCompleteBooking(tx: TxClient, bookingId: string, now: Date): Promise<boolean> {
  const booking = await tx.booking.findUnique({
    where: { id: bookingId },
    select: { status: true },
  });
  if (!booking || booking.status === "completed" || booking.status === "paid_out") {
    return false;
  }

  const remaining = await tx.jobDay.count({
    where: {
      bookingId,
      executionStatus: { not: "completed" },
    },
  });
  if (remaining > 0) return false;

  await tx.booking.update({
    where: { id: bookingId },
    data: {
      status: "completed",
      completedAt: now,
    },
  });
  return true;
}

async function proposeHourlyHours(
  tx: TxClient,
  dispatchId: string | null | undefined,
  accumulatedActiveMs: number,
): Promise<void> {
  if (!dispatchId) return;
  const dispatch = await tx.crewDispatch.findUnique({
    where: { id: dispatchId },
    select: {
      payType: true,
      hoursSource: true,
      hoursApprovalStatus: true,
      approvedRateCents: true,
      crewMember: { select: { defaultRateCents: true } },
    },
  });
  if (!dispatch || dispatch.payType !== "hourly") return;
  if (dispatch.hoursSource === "manual") return;
  if (
    dispatch.hoursApprovalStatus === "accepted" ||
    dispatch.hoursApprovalStatus === "overridden" ||
    dispatch.hoursApprovalStatus === "locked"
  ) {
    return;
  }

  const rateCents = snapshotHourlyRateCents({
    approvedRateCents: dispatch.approvedRateCents,
    memberDefaultRateCents: dispatch.crewMember.defaultRateCents,
  });
  const proposal = proposedHourlyFromClockMs(accumulatedActiveMs, rateCents);
  if (!proposal) return;

  await tx.crewDispatch.update({
    where: { id: dispatchId },
    data: {
      proposedHours: proposal.proposedHours,
      proposedPayAmountCents: proposal.proposedPayAmountCents,
      hoursSource: "clock",
      hoursApprovalStatus: "proposed",
      ...(dispatch.approvedRateCents == null && rateCents != null
        ? { approvedRateCents: rateCents }
        : {}),
    },
  });
}

export async function applyJobDayExecution(
  input: ApplyExecutionInput,
): Promise<ApplyExecutionOutput> {
  const now = input.now ?? new Date();

  const result = await prisma.$transaction(async (tx) => {
    const existingEvent = await tx.jobExecutionEvent.findUnique({
      where: {
        providerProfileId_idempotencyKey: {
          providerProfileId: input.providerProfileId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { jobDayId: true, action: true },
    });

    const day = await tx.jobDay.findUnique({
      where: { id: input.jobDayId },
      include: {
        booking: {
          select: {
            id: true,
            status: true,
            startedAt: true,
            providerProfileId: true,
          },
        },
        providerProfile: {
          select: {
            id: true,
            jobClockEnabled: true,
            tier: true,
            user: { select: { isStudent: true, studentStatusVerified: true } },
          },
        },
        crewDispatches: {
          select: {
            id: true,
            crewMemberId: true,
            dispatchStatus: true,
            createdAt: true,
          },
        },
        executionSessions: true,
      },
    });
    if (!day) throw new JobDayNotFoundError();
    if (day.providerProfileId !== input.providerProfileId) throw new JobDayForbiddenError();
    if (day.booking.status === "cancelled") throw new JobDayNotFoundError();
    if (!input.actorIsProvider && isTerminalCrewBookingStatus(day.booking.status)) {
      throw new JobDayNotFoundError();
    }

    if (existingEvent) {
      if (existingEvent.jobDayId !== input.jobDayId || existingEvent.action !== input.action) {
        throw new ExecutionIdempotencyConflictError();
      }
    }

    const assigneeKeys = currentAssigneeKeys(input.providerProfileId, day.crewDispatches);
    const actor = actorKey(input.actorKind, input.actorId);
    if (!input.actorIsProvider && !assigneeKeys.includes(actor)) {
      throw new JobDayNotAssignedError();
    }

    const resolvedCrewDispatchId =
      input.actorKind === "crew"
        ? (selectNewestActiveDispatch(
            day.crewDispatches.filter((dispatch) => dispatch.crewMemberId === input.actorId),
          )?.id ?? null)
        : (input.crewDispatchId ?? null);

    if (existingEvent) {
      return {
        jobDayId: day.id,
        bookingId: day.bookingId,
        executionStatus: day.executionStatus,
        clockEnabled: resolveEffectiveClockEnabled({
          plan: {
            tier: day.providerProfile.tier,
            isStudent: day.providerProfile.user.isStudent,
            studentStatusVerified: day.providerProfile.user.studentStatusVerified,
          },
          jobClockEnabled: day.providerProfile.jobClockEnabled,
          clockMode: day.clockMode,
        }),
        completedJobDay: day.executionStatus === "completed",
        completedBooking: day.booking.status === "completed",
        replayed: true,
      };
    }

    const clockEnabled = resolveEffectiveClockEnabled({
      plan: {
        tier: day.providerProfile.tier,
        isStudent: day.providerProfile.user.isStudent,
        studentStatusVerified: day.providerProfile.user.studentStatusVerified,
      },
      jobClockEnabled: day.providerProfile.jobClockEnabled,
      clockMode: day.clockMode,
    });

    const applied = applyExecutionAction({
      action: input.action,
      clockEnabled,
      actorKind: input.actorKind,
      actorId: input.actorId,
      actorIsProvider: input.actorIsProvider,
      sessions: day.executionSessions.map(toSessionSnapshot),
      currentAssigneeKeys: assigneeKeys,
      previous: {
        status: day.executionStatus,
        activeMs: day.activeMs,
        runningStartedAt: day.runningStartedAt,
        firstStartedAt: day.firstStartedAt,
      },
      now,
    });

    const sessionIds = new Map<string, string>();
    for (const session of applied.sessions) {
      const key = sessionActorKey(session);
      if (session.id !== "pending") {
        sessionIds.set(key, session.id);
        await tx.jobExecutionSession.update({
          where: { id: session.id },
          data: {
            status: session.status,
            accumulatedActiveMs: session.accumulatedActiveMs,
            runningStartedAt: session.runningStartedAt,
            pausedAt: session.status === "paused" ? now : null,
            completedAt: session.status === "completed" ? now : null,
          },
        });
        continue;
      }
      const created = await tx.jobExecutionSession.create({
        data: {
          id: randomUUID(),
          providerProfileId: input.providerProfileId,
          jobDayId: day.id,
          crewDispatchId: resolvedCrewDispatchId,
          crewMemberId: input.crewMemberId ?? null,
          actorKind: session.actorKind,
          actorId: session.actorId,
          status: session.status,
          startedAt: session.startedAt,
          accumulatedActiveMs: session.accumulatedActiveMs,
          runningStartedAt: session.runningStartedAt,
        },
        select: { id: true },
      });
      sessionIds.set(key, created.id);
    }

    const touchedKey = actorKey(input.actorKind, input.actorId);
    const touchedSessionId = sessionIds.get(touchedKey) ?? null;

    if (applied.openIssue) {
      if (!input.issue?.reason) {
        throw new ExecutionTransitionError(
          "illegal_transition",
          "An issue reason is required.",
          "ApiErrors.jobs.invalidInput",
        );
      }
      await tx.jobExecutionIssue.create({
        data: {
          id: randomUUID(),
          providerProfileId: input.providerProfileId,
          jobDayId: day.id,
          sessionId: touchedSessionId,
          reason: input.issue.reason.slice(0, 80),
          notes: input.issue.notes?.slice(0, 1000) ?? null,
          openedByActorKind: input.actorKind,
          openedByActorId: input.actorId,
        },
      });
    }

    await tx.jobExecutionEvent.create({
      data: {
        id: randomUUID(),
        providerProfileId: input.providerProfileId,
        jobDayId: day.id,
        sessionId: touchedSessionId,
        action: input.action,
        idempotencyKey: input.idempotencyKey,
        actorKind: input.actorKind,
        actorId: input.actorId,
        payload: input.issue
          ? { reason: input.issue.reason, notes: input.issue.notes ?? null }
          : undefined,
      },
    });

    const crewStatus = crewJobStatusFromExecution(applied.jobDay.status);
    await tx.jobDay.update({
      where: { id: day.id },
      data: {
        executionStatus: applied.jobDay.status,
        activeMs: applied.jobDay.activeMs,
        runningStartedAt: applied.jobDay.runningStartedAt,
        firstStartedAt: applied.jobDay.firstStartedAt,
        status: crewStatus,
        startedAt: applied.jobDay.firstStartedAt,
        completedAt: applied.completedJobDay ? now : day.completedAt,
      },
    });

    const completedByDispatch = new Map<string, number>();
    for (const session of applied.sessions) {
      if (session.status !== "completed") continue;
      const persisted =
        session.id === "pending"
          ? null
          : day.executionSessions.find((row) => row.id === session.id);
      const dispatchId = persisted?.crewDispatchId ?? resolvedCrewDispatchId;
      if (!dispatchId) continue;
      completedByDispatch.set(
        dispatchId,
        (completedByDispatch.get(dispatchId) ?? 0) + session.accumulatedActiveMs,
      );
    }
    for (const [dispatchId, activeMs] of completedByDispatch) {
      await proposeHourlyHours(tx, dispatchId, activeMs);
    }

    if (input.action === "clock_in" && shouldPersistBookingStart(day.booking.status)) {
      await persistBookingStart(tx, {
        bookingId: day.bookingId,
        currentStartedAt: day.booking.startedAt,
        jobDayId: day.id,
        now,
      });
    }

    const completedBooking = applied.completedJobDay
      ? await maybeCompleteBooking(tx, day.bookingId, now)
      : false;

    return {
      jobDayId: day.id,
      bookingId: day.bookingId,
      executionStatus: applied.jobDay.status,
      clockEnabled,
      completedJobDay: applied.completedJobDay,
      completedBooking,
      replayed: false,
    };
  });

  if (result.completedBooking && !result.replayed) {
    let invoiceResult: Awaited<ReturnType<typeof ensureDraftInvoiceForCompletedBooking>> = {
      status: "noop",
      reason: "ensure_failed",
    };
    try {
      invoiceResult = await ensureDraftInvoiceForCompletedBooking(result.bookingId);
    } catch (err) {
      captureException(err, {
        context: "job-day execution ensure-draft-invoice",
        bookingId: result.bookingId,
      });
    }
    try {
      await applyReviewIntentAfterComplete({
        bookingId: result.bookingId,
        providerProfileId: input.providerProfileId,
        requestReview: input.requestReview,
        invoiceResult,
      });
    } catch (err) {
      captureException(err, {
        context: "job-day execution review-intent",
        bookingId: result.bookingId,
      });
    }
    try {
      const { inngest } = await import("@/records/inngest/client");
      await inngest.send({
        name: "comms/job.completed",
        data: { bookingId: result.bookingId, providerProfileId: input.providerProfileId },
      });
    } catch (err) {
      console.warn("[comms] Failed to emit comms/job.completed:", err);
    }
  }

  return result;
}

export async function resolveJobExecutionIssue(input: {
  providerProfileId: string;
  jobDayId: string;
  issueId: string;
  actorId: string;
}): Promise<{ id: string; status: "resolved" }> {
  const issue = await prisma.jobExecutionIssue.findUnique({
    where: { id: input.issueId },
    select: {
      id: true,
      jobDayId: true,
      providerProfileId: true,
      status: true,
    },
  });
  if (!issue || issue.jobDayId !== input.jobDayId) {
    throw new JobDayNotFoundError();
  }
  if (issue.providerProfileId !== input.providerProfileId) {
    throw new JobDayForbiddenError();
  }
  if (issue.status === "resolved") {
    return { id: issue.id, status: "resolved" };
  }
  await prisma.jobExecutionIssue.update({
    where: { id: issue.id },
    data: {
      status: "resolved",
      resolvedAt: new Date(),
      resolvedByActorId: input.actorId,
    },
  });
  return { id: issue.id, status: "resolved" };
}

export async function listLegalCrewJobDays(input: {
  providerProfileId: string;
  crewMemberId: string;
  now?: Date;
  action?: ExecutionAction;
}): Promise<SafeJobDayChoice[]> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: input.providerProfileId },
    select: {
      timezone: true,
      jobClockEnabled: true,
      tier: true,
      user: { select: { isStudent: true, studentStatusVerified: true } },
    },
  });
  const todayKey = dateKeyInTimeZone(
    input.now ?? new Date(),
    profile?.timezone || "America/New_York",
  );
  const clockRequired = input.action != null && isClockExecutionAction(input.action);

  const days = await prisma.jobDay.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      executionStatus: { not: "completed" },
      booking: { status: { notIn: [...CREW_EXECUTION_TERMINAL_BOOKING_STATUSES] } },
      crewDispatches: {
        some: {
          crewMemberId: input.crewMemberId,
          dispatchStatus: ACTIVE_DISPATCH_STATUS_FILTER,
        },
      },
    },
    select: {
      id: true,
      startsAt: true,
      clockMode: true,
      executionStatus: true,
      booking: {
        select: {
          customerName: true,
          customer: { select: { name: true } },
          providerService: { select: { name: true } },
          serviceOffering: { select: { serviceCategory: { select: { name: true } } } },
        },
      },
    },
    orderBy: { startsAt: "asc" },
  });

  return days
    .filter((day) => {
      if (!isResolvableCrewJobDay(day, todayKey)) return false;
      if (!clockRequired) return true;
      return resolveEffectiveClockEnabled({
        plan: {
          tier: profile?.tier ?? "FREE",
          isStudent: profile?.user?.isStudent ?? false,
          studentStatusVerified: profile?.user?.studentStatusVerified ?? false,
        },
        jobClockEnabled: profile?.jobClockEnabled ?? false,
        clockMode: day.clockMode,
      });
    })
    .map((day) => ({
      jobDayId: day.id,
      startsAt: day.startsAt.toISOString(),
      serviceLabel:
        day.booking.providerService?.name ??
        day.booking.serviceOffering?.serviceCategory?.name ??
        "Scheduled job",
      customerFirstName: (day.booking.customer?.name ?? day.booking.customerName ?? "Customer")
        .trim()
        .split(/\s+/)[0]!,
    }));
}
