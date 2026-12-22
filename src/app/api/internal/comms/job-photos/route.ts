// Comms -> Village job photos for the booking page. When an owner texts Vinny
// a before and after (or one finished-job photo) and confirms, the messaging side
// (no service-role key, no public.* writes) sends the bytes here, signed with
// COMMS_INTERNAL_SECRET over the whole body. Village re-encodes them, stores
// them in the private `portfolio` bucket like the app's own uploader, and
// creates the portfolio project the public page already renders.
//
// Comms sends bytes, not links: it is the side that knows a photo was texted
// by this owner in this chat, so Village never fetches a URL from a request.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { addJobPhotosFromBytes, jobPhotosProjectIsLive } from "@/records/lib/booking-page/job-photos";
import { completeKey, releaseKey, reserveKey } from "@/records/lib/idempotency/reserve-key";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";

export const runtime = "nodejs";

const KEY_TOOL = "comms_job_photos";

const photoSchema = z.object({
  // The lib re-checks the decoded size and that the bytes are a real photo.
  base64: z.string().min(1).max(14_000_000),
  fileName: z.string().max(120).nullable().optional(),
});

const bodySchema = z
  .object({
    providerProfileId: z.string().uuid(),
    before: photoSchema.nullable().optional(),
    after: photoSchema.nullable().optional(),
    caption: z.string().max(1000).nullable().optional(),
    /** Same photos, same key: a retry after a timeout replays instead of adding a second card. */
    idempotencyKey: z.string().min(16).max(100),
  })
  .refine((body) => Boolean(body.before || body.after), { message: "Send at least one photo" });

const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status });

const decode = (photo: z.infer<typeof photoSchema> | null | undefined) =>
  photo
    ? {
        bytes: new Uint8Array(Buffer.from(photo.base64, "base64")),
        fileName: photo.fileName ?? null,
      }
    : null;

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

  const ref = {
    providerProfileId: body.providerProfileId,
    toolName: KEY_TOOL,
    key: body.idempotencyKey,
  };
  let reservation: Awaited<ReturnType<typeof reserveKey>>;
  try {
    reservation = await reserveKey(ref);
    if (!reservation.reserved && reservation.result) {
      // Already saved: answer with that result so no second card is created.
      // But only while that card still exists. If the owner removed it in the
      // app and asked again, replaying would say "added" with nothing there.
      const savedId = (reservation.result as { projectId?: unknown }).projectId;
      if (
        typeof savedId === "string" &&
        (await jobPhotosProjectIsLive(body.providerProfileId, savedId))
      ) {
        return NextResponse.json(reservation.result);
      }
      await releaseKey(ref);
      reservation = await reserveKey(ref);
    }
  } catch (err) {
    // The key row points at the profile, so an unknown id fails here first.
    if ((err as { code?: unknown } | null)?.code === "P2003") {
      return error("Village could not find your business profile.", 404);
    }
    throw err;
  }
  if (!reservation.reserved) {
    return error("Those photos are still being saved. Check the page in a minute.", 409);
  }

  try {
    const result = await addJobPhotosFromBytes({
      providerProfileId: body.providerProfileId,
      before: decode(body.before),
      after: decode(body.after),
      caption: body.caption ?? null,
    });
    if (!result.ok) {
      await releaseKey(ref);
      return error(result.error, result.status);
    }
    await completeKey(ref, result);
    return NextResponse.json(result);
  } catch (err) {
    await releaseKey(ref);
    throw err;
  }
}
