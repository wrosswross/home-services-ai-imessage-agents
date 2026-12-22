import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { apiError } from "@/records/lib/api/errors";
import {
  applyJobDayExecution,
  ExecutionIdempotencyConflictError,
  JobDayForbiddenError,
  JobDayNotAssignedError,
  JobDayNotFoundError,
  listLegalCrewJobDays,
} from "@/records/lib/jobs/apply-execution";
import { ExecutionTransitionError } from "@/records/lib/jobs/execution-state";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { resolveCrewMemberForSender } from "@/records/lib/jobs/resolve-crew-actor";
import {
  ACTIVE_DISPATCH_STATUS_FILTER,
  NEWEST_ACTIVE_DISPATCH_ORDER,
} from "@/records/lib/crew/dispatch-status";
import { prisma } from "@/records/lib/prisma";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  idempotencyKey: z.string().trim().min(1).max(200),
  actorId: z.string().min(1).max(200),
  senderPhoneE164: z.string().min(1).max(20),
  action: z.enum(["clock_in", "pause", "resume", "issue", "complete"]),
  jobDayId: z.string().uuid().optional(),
  issue: z
    .object({
      reason: z.string().trim().min(1).max(80),
      notes: z.string().trim().max(1000).optional(),
    })
    .optional(),
});

export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return apiError("Invalid input", "ApiErrors.jobs.invalidInput", { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return apiError("Invalid input", "ApiErrors.jobs.invalidInput", { status: 400 });
  }

  const crew = await resolveCrewMemberForSender({
    providerProfileId: parsed.data.providerProfileId,
    senderPhoneE164: parsed.data.senderPhoneE164,
  });
  if (!crew) {
    return apiError("You are not assigned to this job", "ApiErrors.jobs.notAssigned", {
      status: 403,
    });
  }

  const choices = await listLegalCrewJobDays({
    providerProfileId: parsed.data.providerProfileId,
    crewMemberId: crew.id,
    action: parsed.data.action,
  });

  let jobDayId = parsed.data.jobDayId;
  if (!jobDayId) {
    if (choices.length === 0) {
      return apiError("Job not found", "ApiErrors.jobs.notFound", { status: 404 });
    }
    if (choices.length > 1) {
      return NextResponse.json(
        {
          error: "More than one job matches. Choose which job this is for.",
          messageKey: "ApiErrors.jobs.ambiguousJobDay",
          choices,
        },
        { status: 409 },
      );
    }
    jobDayId = choices[0]!.jobDayId;
  } else if (!choices.some((choice) => choice.jobDayId === jobDayId)) {
    return apiError("You are not assigned to this job", "ApiErrors.jobs.notAssigned", {
      status: 403,
    });
  }

  const dispatch = await prisma.crewDispatch.findFirst({
    where: {
      jobDayId,
      crewMemberId: crew.id,
      dispatchStatus: ACTIVE_DISPATCH_STATUS_FILTER,
    },
    orderBy: NEWEST_ACTIVE_DISPATCH_ORDER,
    select: { id: true },
  });

  try {
    const result = await applyJobDayExecution({
      providerProfileId: parsed.data.providerProfileId,
      jobDayId,
      actorKind: "crew",
      actorId: crew.id,
      actorIsProvider: false,
      action: parsed.data.action,
      idempotencyKey: parsed.data.idempotencyKey,
      crewDispatchId: dispatch?.id ?? null,
      crewMemberId: crew.id,
      ...(parsed.data.issue ? { issue: parsed.data.issue } : {}),
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ExecutionTransitionError) {
      const status = err.code === "clock_disabled" ? 403 : 409;
      return apiError(err.message, err.messageKey, { status });
    }
    if (
      err instanceof JobDayNotFoundError ||
      err instanceof JobDayForbiddenError ||
      err instanceof JobDayNotAssignedError ||
      err instanceof ExecutionIdempotencyConflictError
    ) {
      return apiError(err.message, err.messageKey, { status: err.status });
    }
    throw err;
  }
}
