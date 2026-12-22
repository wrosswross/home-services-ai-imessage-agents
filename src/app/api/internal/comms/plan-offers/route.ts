// Comms -> Village: Vinny's plan offer after a one-time job. Village decides
// whether there is a plan to offer and makes the
// sign-up page (/p/[token] in sign-up mode); comms asks the one question
// through the send gate and texts the link on a yes. Signed with
// COMMS_INTERNAL_SECRET (body HMAC, timingSafeEqual); the provider is comms'
// resolved tenant for the job, never anything read from a message.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { preparePlanOfferAfterJob } from "@/records/lib/plans/plan-offer-after-job";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  bookingId: z.string().uuid(),
});

export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const result = await preparePlanOfferAfterJob(parsed.data);
  if (!result.available && result.reason === "not_found") {
    return NextResponse.json({ error: "Job not found", reason: result.reason }, { status: 404 });
  }
  return NextResponse.json(result);
}
