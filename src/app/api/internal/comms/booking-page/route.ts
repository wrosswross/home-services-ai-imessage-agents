// Comms -> Village booking page edits for Vinny over text. The messaging side must
// not write public.* itself; it signs the body (provider id included) with
// COMMS_INTERNAL_SECRET and Village runs the same rules the Claude connector
// uses (src/lib/booking-page).
//
// "plan" writes nothing and returns a confirmToken for that exact preview.
// "apply" takes only that token: it saves the change inside it, once, and
// refuses if the page changed since the preview.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  applyBookingPageChange,
  BOOKING_PAGE_CHANGE_KINDS,
  planBookingPageChange,
} from "@/records/lib/booking-page/changes";
import { issuePlanToken, linesDigest, verifyPlanToken } from "@/records/lib/booking-page/plan-token";
import { getBookingPageStatus } from "@/records/lib/booking-page/status";
import { completeKey, releaseKey, reserveKey } from "@/records/lib/idempotency/reserve-key";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";

export const runtime = "nodejs";

const APPLY_KEY_TOOL = "comms_booking_page_apply";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ providerProfileId: z.string().uuid(), action: z.literal("status") }),
  z.object({
    providerProfileId: z.string().uuid(),
    action: z.literal("plan"),
    kind: z.enum(BOOKING_PAGE_CHANGE_KINDS),
    // Validated by the builder for `kind`, so the error names the bad field.
    input: z.unknown(),
  }),
  z.object({
    providerProfileId: z.string().uuid(),
    action: z.literal("apply"),
    confirmToken: z.string().min(20).max(16000),
  }),
]);

const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status });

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

  if (body.action === "status") {
    const status = await getBookingPageStatus(body.providerProfileId);
    if (!status) return error("Profile not found", 404);
    return NextResponse.json(status);
  }

  if (body.action === "plan") {
    const change = { kind: body.kind, input: body.input };
    const outcome = await planBookingPageChange(body.providerProfileId, change);
    if (!outcome.ok) return error(outcome.error, outcome.status);
    if (outcome.noChange) {
      return NextResponse.json({ applied: false, noChange: true, lines: outcome.lines });
    }
    const token = issuePlanToken({
      providerProfileId: body.providerProfileId,
      kind: body.kind,
      change: body.input,
      lines: outcome.lines,
    });
    if (!token) return error("Internal API is not configured", 503);
    return NextResponse.json({
      applied: false,
      noChange: false,
      lines: outcome.lines,
      confirmToken: token.token,
      issuedAt: token.issuedAt,
      expiresAt: token.expiresAt,
    });
  }

  const checked = verifyPlanToken(body.confirmToken, body.providerProfileId);
  if (!checked.ok) {
    return checked.reason === "expired"
      ? error("That preview expired. Preview the change again.", 410)
      : error("That confirmation isn't valid for this business. Preview the change again.", 403);
  }
  const { claims } = checked;

  const ref = {
    providerProfileId: body.providerProfileId,
    toolName: APPLY_KEY_TOOL,
    key: claims.n,
  };
  const reservation = await reserveKey(ref);
  if (!reservation.reserved) {
    return error("That change was already saved. Preview again to make another change.", 409);
  }

  try {
    const change = { kind: claims.k, input: claims.c };
    const current = await planBookingPageChange(body.providerProfileId, change);
    if (!current.ok || current.noChange || linesDigest(current.lines) !== claims.h) {
      await releaseKey(ref);
      return error(
        "The booking page changed since the preview. Preview the change again and read it back.",
        409,
      );
    }
    const saved = await applyBookingPageChange(body.providerProfileId, change);
    if (!saved.ok) {
      await releaseKey(ref);
      return error(saved.error, saved.status);
    }
    const response = { applied: !saved.noChange, noChange: saved.noChange, lines: saved.lines };
    await completeKey(ref, response);
    return NextResponse.json(response);
  } catch (err) {
    await releaseKey(ref);
    throw err;
  }
}
