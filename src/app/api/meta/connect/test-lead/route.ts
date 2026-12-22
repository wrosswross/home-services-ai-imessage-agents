import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { resolveConnectionActor } from "@/records/lib/meta/connect/auth";
import { readTestLeadStatus, sendConnectionTestLead } from "@/records/lib/meta/connect/test-lead";

/**
 * POST: send one test lead to a form (Meta allows one per form). GET
 * ?leadgenId=: whether it came back through the webhook, and what Village read.
 */

const postSchema = z.object({ formId: z.string().trim().min(1).max(64) });

export async function POST(request: NextRequest) {
  const actor = await resolveConnectionActor();
  if (actor instanceof NextResponse) return actor;
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const result = await sendConnectionTestLead({
    connectionId: actor.connectionId,
    formId: parsed.data.formId,
    actorName: actor.actorName,
  });
  if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 409 });
  return NextResponse.json(result);
}

export async function GET(request: NextRequest) {
  const actor = await resolveConnectionActor();
  if (actor instanceof NextResponse) return actor;
  const leadgenId = request.nextUrl.searchParams.get("leadgenId")?.trim();
  if (!leadgenId || leadgenId.length > 64) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  return NextResponse.json(
    await readTestLeadStatus({
      connectionId: actor.connectionId,
      leadgenId,
      providerProfileId: actor.providerProfileId,
    }),
  );
}
