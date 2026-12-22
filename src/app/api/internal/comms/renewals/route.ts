// Comms -> Village: Vinny's renewal review in chat ("roll my mowing and lawn
// plans into next season, 5% more"). `preview` returns the same review the
// owner's sheet shows; `start` sends the asks after the owner's yes, and
// refuses when the review changed since the preview (the code differs).
// Signed with COMMS_INTERNAL_SECRET; the provider is the resolved tenant.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { loadRenewalPreview } from "@/records/lib/service-agreements/renewals/preview";
import {
  proposalSearchParams,
  renewalProposalInputSchema,
  toProposalInput,
} from "@/records/lib/service-agreements/renewals/request";
import { startRenewals } from "@/records/lib/service-agreements/renewals/start";

export const runtime = "nodejs";

const bodySchema = z.discriminatedUnion("op", [
  renewalProposalInputSchema.extend({
    op: z.literal("preview"),
    providerProfileId: z.string().uuid(),
  }),
  renewalProposalInputSchema.extend({
    op: z.literal("start"),
    providerProfileId: z.string().uuid(),
    code: z.string().min(1).max(32),
  }),
]);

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
  const body = parsed.data;
  const input = toProposalInput(body);

  if (body.op === "preview") {
    const preview = await loadRenewalPreview(body.providerProfileId, input);
    // The sheet link carries the same choices, so "Review texts" opens this review.
    return NextResponse.json({ ...preview, reviewQuery: proposalSearchParams(body).toString() });
  }

  const result = await startRenewals({
    providerProfileId: body.providerProfileId,
    ...input,
    expectedCode: body.code,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: 409 });
  }
  return NextResponse.json({
    asked: result.asked,
    heldBack: result.heldBack,
    tooLate: result.tooLate,
    noticeAt: result.noticeAt?.toISOString() ?? null,
    queued: result.queued,
  });
}
