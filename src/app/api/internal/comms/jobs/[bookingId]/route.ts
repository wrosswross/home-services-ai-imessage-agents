import type { NextRequest } from "next/server";
import { z } from "zod";

import { getJobVisibilityForTenant, updateJobForTenant } from "@/records/lib/internal-comms/jobs";
import {
  authorizeInternalRequest,
  contractError,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

type Params = { params: Promise<{ bookingId: string }> };

const bookingIdSchema = z.string().uuid();

/** What the calendar shows for this job, and why not. */
export async function GET(request: NextRequest, { params }: Params) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { bookingId } = await params;
  if (!bookingIdSchema.safeParse(bookingId).success) {
    return toResponse(contractError("invalid", "bookingId must be a UUID", 400));
  }
  return toResponse(await getJobVisibilityForTenant(auth.tenant, bookingId));
}

/** Change time, duration, service, price or address in place. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { bookingId } = await params;
  if (!bookingIdSchema.safeParse(bookingId).success) {
    return toResponse(contractError("invalid", "bookingId must be a UUID", 400));
  }
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "jobs.update" }, () =>
    updateJobForTenant(auth.tenant, bookingId, body),
  );
}
