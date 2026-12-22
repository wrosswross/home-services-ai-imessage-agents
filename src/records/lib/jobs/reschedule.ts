import { randomUUID } from "node:crypto";
import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { buildRescheduleDraft } from "@/records/lib/jobs/reschedule-draft";
import { updateJobDay } from "@/records/lib/jobs/job-days";
import { JobDayForbiddenError, JobDayNotFoundError } from "@/records/lib/jobs/apply-execution";

export class FixedTimeLockedError extends Error {
  readonly status = 409 as const;
  readonly messageKey = "ApiErrors.jobs.fixedTimeLocked";
  constructor() {
    super("This appointment is fixed and cannot move without customer agreement.");
    this.name = "FixedTimeLockedError";
  }
}

/** Editor start-time writes need explicit accepted consent to move a fixed JobDay. */
export function assertEditorAcceptedConsentForFixedMove(input: {
  timeLock: "flexible" | "fixed" | string;
  currentStartsAt: Date;
  nextStartsAt: Date;
  acceptedConsent?: boolean;
}): void {
  if (input.currentStartsAt.getTime() === input.nextStartsAt.getTime()) return;
  if (input.timeLock === "fixed" && input.acceptedConsent !== true) {
    throw new FixedTimeLockedError();
  }
}

export class RescheduleRequestNotFoundError extends Error {
  readonly status = 404 as const;
  readonly messageKey = "ApiErrors.jobs.notFound";
  constructor() {
    super("Reschedule request not found");
    this.name = "RescheduleRequestNotFoundError";
  }
}

export class RescheduleIdempotencyConflictError extends Error {
  readonly status = 409 as const;
  readonly messageKey = "ApiErrors.jobs.idempotencyConflict";
  constructor() {
    super("This request was already used for a different job or action.");
    this.name = "RescheduleIdempotencyConflictError";
  }
}

function decisionStatus(
  decision: "accepted" | "declined" | "needs_attention",
): "accepted" | "declined" | "needs_attention" {
  return decision;
}

function isTerminalDecision(status: string): status is "accepted" | "declined" {
  return status === "accepted" || status === "declined";
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export async function createOrUpdateRescheduleRequest(input: {
  providerProfileId: string;
  jobDayId: string;
  proposedStartsAt: Date;
  customerAgreed?: boolean;
}): Promise<
  | { kind: "applied"; jobDayId: string; startsAt: string }
  | { kind: "pending"; requestId: string; draftText: string }
> {
  const day = await prisma.jobDay.findUnique({
    where: { id: input.jobDayId },
    include: {
      providerProfile: {
        select: {
          id: true,
          timezone: true,
          businessName: true,
          user: { select: { firstName: true } },
        },
      },
    },
  });
  if (!day) throw new JobDayNotFoundError();
  if (day.providerProfileId !== input.providerProfileId) throw new JobDayForbiddenError();

  if (input.customerAgreed || day.timeLock === "flexible") {
    await prisma.$transaction(async (tx) => {
      // Flexible moves stay flexible. Customer-agreed (and later accepted
      // request) writes stay or become fixed.
      await updateJobDay(tx, {
        jobDayId: day.id,
        startsAt: input.proposedStartsAt,
        ...(input.customerAgreed ? { timeLock: "fixed" as const } : {}),
      });
      await tx.jobDayRescheduleRequest.updateMany({
        where: { jobDayId: day.id, status: "pending" },
        data: {
          status: "accepted",
          acceptedAt: new Date(),
          acceptedBy: "provider_confirmed",
          proposedStartsAt: input.proposedStartsAt,
        },
      });
    });
    return { kind: "applied", jobDayId: day.id, startsAt: input.proposedStartsAt.toISOString() };
  }

  const draftText = buildRescheduleDraft({
    firstName: day.providerProfile.user.firstName,
    businessName: day.providerProfile.businessName ?? "",
    oldStartsAt: day.startsAt,
    proposedStartsAt: input.proposedStartsAt,
    timeZone: day.providerProfile.timezone,
  });

  const existing = await prisma.jobDayRescheduleRequest.findFirst({
    where: { jobDayId: day.id, status: "pending" },
    select: { id: true },
  });

  const row = existing
    ? await prisma.jobDayRescheduleRequest.update({
        where: { id: existing.id },
        data: {
          oldStartsAt: day.startsAt,
          proposedStartsAt: input.proposedStartsAt,
          draftText,
        },
        select: { id: true, draftText: true },
      })
    : await prisma.jobDayRescheduleRequest.create({
        data: {
          id: randomUUID(),
          jobDayId: day.id,
          providerProfileId: input.providerProfileId,
          oldStartsAt: day.startsAt,
          proposedStartsAt: input.proposedStartsAt,
          draftText,
        },
        select: { id: true, draftText: true },
      });

  return { kind: "pending", requestId: row.id, draftText: row.draftText };
}

export async function applyRescheduleDecision(input: {
  providerProfileId: string;
  requestId: string;
  decision: "accepted" | "declined" | "needs_attention";
  idempotencyKey: string;
}): Promise<{ requestId: string; status: string; applied: boolean; replayed: boolean }> {
  const expectedStatus = decisionStatus(input.decision);

  const replayIfSameDecision = (row: {
    id: string;
    status: string;
    decisionIdempotencyKey: string | null;
  }): { requestId: string; status: string; applied: boolean; replayed: boolean } => {
    if (row.decisionIdempotencyKey && row.decisionIdempotencyKey !== input.idempotencyKey) {
      throw new RescheduleIdempotencyConflictError();
    }
    if (row.status !== expectedStatus) {
      throw new RescheduleIdempotencyConflictError();
    }
    return {
      requestId: row.id,
      status: row.status,
      applied: row.status === "accepted",
      replayed: true,
    };
  };

  // Partial unique lives in SQL (`decision_idempotency_key IS NOT NULL`).
  // Prisma cannot model that, so look up with findFirst rather than @@unique.
  const existingByKey = await prisma.jobDayRescheduleRequest.findFirst({
    where: {
      providerProfileId: input.providerProfileId,
      decisionIdempotencyKey: input.idempotencyKey,
    },
    select: { id: true, status: true, decisionIdempotencyKey: true, providerProfileId: true },
  });
  if (existingByKey && existingByKey.id !== input.requestId) {
    throw new RescheduleIdempotencyConflictError();
  }
  if (existingByKey && existingByKey.id === input.requestId) {
    return replayIfSameDecision(existingByKey);
  }

  const request = await prisma.jobDayRescheduleRequest.findUnique({
    where: { id: input.requestId },
    include: { jobDay: { select: { id: true, providerProfileId: true, startsAt: true } } },
  });
  if (!request) throw new RescheduleRequestNotFoundError();
  if (request.providerProfileId !== input.providerProfileId) throw new JobDayForbiddenError();

  const claimFromNeedsAttention =
    request.status === "needs_attention" && isTerminalDecision(expectedStatus);
  if (request.status !== "pending" && !claimFromNeedsAttention) {
    return replayIfSameDecision(request);
  }

  const now = new Date();
  try {
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.jobDayRescheduleRequest.updateMany({
        where: claimFromNeedsAttention
          ? {
              id: request.id,
              providerProfileId: input.providerProfileId,
              status: "needs_attention",
              decisionIdempotencyKey: request.decisionIdempotencyKey,
            }
          : {
              id: request.id,
              providerProfileId: input.providerProfileId,
              status: "pending",
              decisionIdempotencyKey: null,
            },
        data: {
          status: expectedStatus,
          decisionIdempotencyKey: input.idempotencyKey,
          ...(expectedStatus === "accepted" ? { acceptedAt: now, acceptedBy: "customer" } : {}),
        },
      });

      if (claimed.count === 0) {
        const current = await tx.jobDayRescheduleRequest.findUnique({
          where: { id: request.id },
          select: { id: true, status: true, decisionIdempotencyKey: true },
        });
        if (!current) throw new RescheduleRequestNotFoundError();
        return replayIfSameDecision(current);
      }

      if (expectedStatus === "accepted") {
        await updateJobDay(tx, {
          jobDayId: request.jobDayId,
          startsAt: request.proposedStartsAt,
          timeLock: "fixed",
        });
      }

      return {
        requestId: request.id,
        status: expectedStatus,
        applied: expectedStatus === "accepted",
        replayed: false,
      };
    });
    return result;
  } catch (err) {
    if (err instanceof RescheduleIdempotencyConflictError) throw err;
    if (err instanceof RescheduleRequestNotFoundError) throw err;
    if (isUniqueViolation(err)) throw new RescheduleIdempotencyConflictError();
    throw err;
  }
}

export async function loadRescheduleDraft(input: {
  providerProfileId: string;
  requestId: string;
}): Promise<{ requestId: string; draftText: string; jobDayId: string; status: string }> {
  const request = await prisma.jobDayRescheduleRequest.findUnique({
    where: { id: input.requestId },
    select: {
      id: true,
      draftText: true,
      jobDayId: true,
      status: true,
      providerProfileId: true,
    },
  });
  if (!request) throw new RescheduleRequestNotFoundError();
  if (request.providerProfileId !== input.providerProfileId) throw new JobDayForbiddenError();
  return {
    requestId: request.id,
    draftText: request.draftText,
    jobDayId: request.jobDayId,
    status: request.status,
  };
}
