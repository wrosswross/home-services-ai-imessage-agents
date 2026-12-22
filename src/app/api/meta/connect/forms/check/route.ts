import { NextResponse, type NextRequest } from "next/server";

import { resolveConnectionActor } from "@/records/lib/meta/connect/auth";
import { fixFormMatch, loadFormCheck } from "@/records/lib/meta/connect/form-fix-store";
import { formFixBodySchema } from "@/records/lib/meta/connect/form-fix-schema";

/**
 * "Check questions" on the connect page: GET ?formId= reads Vinny's
 * match for one form; PATCH saves one fix on tap. The connector whose cookie
 * made the connection, or the signed-in owner.
 */

export async function GET(request: NextRequest) {
  const actor = await resolveConnectionActor();
  if (actor instanceof NextResponse) return actor;
  const formId = request.nextUrl.searchParams.get("formId")?.trim();
  if (!formId || formId.length > 64) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const form = await loadFormCheck({
    providerProfileId: actor.providerProfileId,
    connectionId: actor.connectionId,
    formId,
  });
  if (!form) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ form }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: NextRequest) {
  const actor = await resolveConnectionActor();
  if (actor instanceof NextResponse) return actor;
  const parsed = formFixBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const result = await fixFormMatch({
    providerProfileId: actor.providerProfileId,
    connectionId: actor.connectionId,
    formId: parsed.data.formId,
    change: parsed.data.change,
    actorName: actor.actorName,
  });
  if (!result.ok) {
    if (result.reason === "unchanged") {
      const form = await loadFormCheck({
        providerProfileId: actor.providerProfileId,
        connectionId: actor.connectionId,
        formId: parsed.data.formId,
      });
      return NextResponse.json({ form });
    }
    return NextResponse.json(
      { error: result.reason },
      { status: result.reason === "not_found" ? 404 : 409 },
    );
  }
  return NextResponse.json({ form: result.form });
}
