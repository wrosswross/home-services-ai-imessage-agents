// Comms -> Village: has the owner claimed their page, and is it getting
// traffic? Signed with COMMS_INTERNAL_SECRET. Vinny reads the stage and the
// talking points, then words the text itself.
//
// "status" reads one owner. "send_claim_link" makes a fresh claim link for an
// account an admin set up (older links stop working); comms texts it only to
// the returned phoneE164, the owner's own number. "due" lists owners made in
// the last 60 days who still need a claim or traffic nudge, for comms' cron.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { issueClaimForOwner, OwnerClaimError } from "@/records/lib/owner-claim/claim";
import { listLinkChecksDue, loadLinkCheck } from "@/records/lib/owner-claim/link-check";
import { claimPath } from "@/records/lib/owner-claim/token";
import { getSiteUrl } from "@/records/lib/site-url";

export const runtime = "nodejs";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), providerProfileId: z.string().uuid() }),
  z.object({
    action: z.literal("send_claim_link"),
    providerProfileId: z.string().uuid(),
    /** The owner's number in comms. Village refuses before making a link if it differs. */
    expectedPhoneE164: z.string().min(7).max(32).optional(),
  }),
  z.object({ action: z.literal("due"), limit: z.number().int().min(1).max(500).optional() }),
]);

const error = (message: string, status: number, code?: string) =>
  NextResponse.json(code ? { error: message, code } : { error: message }, { status });

export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return error("Invalid input", 400);
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return error("Invalid input", 400);
  const body = parsed.data;

  if (body.action === "due") {
    return NextResponse.json({ due: await listLinkChecksDue(new Date(), body.limit) });
  }

  if (body.action === "status") {
    const check = await loadLinkCheck(body.providerProfileId);
    if (!check) return error("Profile not found", 404);
    return NextResponse.json(check);
  }

  try {
    const issued = await issueClaimForOwner({
      providerProfileId: body.providerProfileId,
      expectedPhoneE164: body.expectedPhoneE164,
    });
    const site = getSiteUrl().replace(/\/+$/, "");
    return NextResponse.json({
      claimUrl: `${site}${claimPath(issued.token)}`,
      pageUrl: issued.slug ? `${site}/s/${issued.slug}` : null,
      expiresAt: issued.expiresAt.toISOString(),
      phoneE164: issued.phoneE164,
    });
  } catch (err) {
    if (err instanceof OwnerClaimError) return error(err.message, err.status, err.code);
    console.error("[link-check] claim link failed", { err: String(err) });
    return error("Could not make a claim link.", 500);
  }
}
