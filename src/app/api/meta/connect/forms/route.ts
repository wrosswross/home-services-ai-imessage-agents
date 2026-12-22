import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { resolveConnectionActor } from "@/records/lib/meta/connect/auth";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { setFormRouteEnabled } from "@/records/lib/meta/connect/form-routes";

/** The connector (or the owner) switches one form on or off. */
const schema = z.object({ formId: z.string().trim().min(1).max(64), enabled: z.boolean() });

export async function PATCH(request: NextRequest) {
  const actor = await resolveConnectionActor();
  if (actor instanceof NextResponse) return actor;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const changed = await setFormRouteEnabled({ connectionId: actor.connectionId, ...parsed.data });
  if (!changed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await recordMetaConnectionEvent({
    providerProfileId: actor.providerProfileId,
    connectionId: actor.connectionId,
    kind: "form_switched",
    actorName: actor.actorName,
    detail: parsed.data,
  });
  return NextResponse.json({ ok: true });
}
