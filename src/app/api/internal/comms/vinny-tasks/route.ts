// Comms -> Village: count one Vinny task for the owner (one owner-initiated
// agent run that did something). Signed with COMMS_INTERNAL_SECRET. The run id
// makes a retried Inngest step count once.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { recordVinnyTask } from "@/records/lib/billing/record-vinny-task";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  runId: z.string().min(1).max(120),
  source: z.string().min(1).max(40),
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

  try {
    return NextResponse.json(await recordVinnyTask(parsed.data));
  } catch (err) {
    // A missing profile (deleted account) is the only expected failure.
    console.error("[vinny-tasks] record failed", { err: String(err) });
    return NextResponse.json({ error: "Could not record the task" }, { status: 404 });
  }
}
