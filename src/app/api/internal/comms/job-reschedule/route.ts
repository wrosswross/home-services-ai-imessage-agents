import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { apiError } from "@/records/lib/api/errors";
import { JobDayForbiddenError } from "@/records/lib/jobs/apply-execution";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import {
  applyRescheduleDecision,
  RescheduleIdempotencyConflictError,
  RescheduleRequestNotFoundError,
} from "@/records/lib/jobs/reschedule";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  idempotencyKey: z.string().trim().min(1).max(200),
  requestId: z.string().uuid(),
  decision: z.enum(["accepted", "declined", "needs_attention"]),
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

  try {
    const result = await applyRescheduleDecision(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    if (
      err instanceof RescheduleRequestNotFoundError ||
      err instanceof JobDayForbiddenError ||
      err instanceof RescheduleIdempotencyConflictError
    ) {
      return apiError(err.message, err.messageKey, { status: err.status });
    }
    throw err;
  }
}
