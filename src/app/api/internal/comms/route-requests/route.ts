// Comms -> Village: a moved customer asked for another day.
// The messaging side signs the body with COMMS_INTERNAL_SECRET, like every
// /api/internal/comms route, after Vinny reads the reply.
//
// "request" records the ask: a day that fits the route is done at once
// (status "fit"); one that doesn't comes back "open" with the extra driving,
// and comms files it in Needs You. "settle" is the owner's call from Needs You
// or chat: "allow" moves the plan to the asked day and pins it there, "keep"
// leaves them on their street's day. Comms texts the customer either way.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { loadProviderRouteContext } from "@/records/lib/route-proposals/load-week";
import { recordRouteRequest, settleRouteRequest } from "@/records/lib/route-proposals/requests";

export const runtime = "nodejs";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("request"),
    providerProfileId: z.string().uuid(),
    visitId: z.string().uuid(),
    requestedWeekday: z.number().int().min(0).max(6),
  }),
  z.object({
    action: z.literal("settle"),
    providerProfileId: z.string().uuid(),
    visitId: z.string().uuid(),
    decision: z.enum(["allow", "keep"]),
  }),
]);

const STATUS: Record<string, number> = { not_found: 404, already_decided: 409, not_open: 409 };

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

  const ctx = await loadProviderRouteContext(body.providerProfileId);
  if (!ctx) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const result =
    body.action === "request"
      ? await recordRouteRequest({ ...body, timeZone: ctx.timeZone })
      : await settleRouteRequest({ ...body, timeZone: ctx.timeZone });
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: STATUS[result.reason] ?? 409 });
  }
  return NextResponse.json(result);
}
