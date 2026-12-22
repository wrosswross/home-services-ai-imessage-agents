// Comms -> Village: time off the owner tells Vinny about by text ("I'm not
// working this Thursday", "on vacation Dec 20 to Jan 2"). The messaging side signs
// the body (provider id included) with COMMS_INTERNAL_SECRET; Village writes
// the blocked dates the same way the app's hours screen does, so the public
// booking page stops offering them.
//
// "list" reads upcoming time off. "add" and "remove" take one date or a
// start/end range (both days included) in the provider's own calendar dates.
// With dryRun they write nothing and report what the save would do; comms
// reads that back to the owner before saving.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { OVERRIDE_DATE_REGEX } from "@/records/lib/availability/overrides";
import {
  addTimeOff,
  listTimeOff,
  removeTimeOff,
  resolveTimeOffDates,
  todayForProvider,
} from "@/records/lib/availability/time-off";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { prisma } from "@/records/lib/prisma";

export const runtime = "nodejs";

const dateField = z.string().regex(OVERRIDE_DATE_REGEX);
const rangeFields = {
  providerProfileId: z.string().uuid(),
  startDate: dateField,
  endDate: dateField.nullish(),
  dryRun: z.boolean().optional().default(false),
};

const bodySchema = z.discriminatedUnion("action", [
  z.object({ providerProfileId: z.string().uuid(), action: z.literal("list") }),
  z.object({ action: z.literal("add"), ...rangeFields }),
  z.object({ action: z.literal("remove"), ...rangeFields }),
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

  const profile = await prisma.providerProfile.findUnique({
    where: { id: body.providerProfileId },
    select: { id: true, timezone: true },
  });
  if (!profile) return error("Profile not found", 404);
  const today = todayForProvider(profile.timezone);

  if (body.action === "list") {
    return NextResponse.json({
      today,
      timezone: profile.timezone,
      timeOff: await listTimeOff(profile.id, today),
    });
  }

  const span = resolveTimeOffDates(body.startDate, body.endDate);
  if (!span.ok) return error(span.error, 400);

  if (body.action === "add") {
    // Catches a wrong year before it is saved; blocking past days does nothing.
    if (span.endDate < today) {
      return error(`Those dates are already past. Today is ${today} for this business.`, 400);
    }
    const result = await addTimeOff(profile.id, span, { dryRun: body.dryRun });
    return NextResponse.json({ today, ...result });
  }

  const result = await removeTimeOff(profile.id, span, { dryRun: body.dryRun });
  return NextResponse.json({ today, ...result });
}
