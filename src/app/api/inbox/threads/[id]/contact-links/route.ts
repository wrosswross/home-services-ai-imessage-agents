import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { getThreadParticipantContactLinks } from "@/lib/inbox/thread-contact-links";
import { ParticipantContactLinksResponseSchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const links = await getThreadParticipantContactLinks(auth.tenantId, id);

  if (!links) {
    return Response.json(
      { error: "Contact links unavailable for this thread" },
      { status: 404 },
    );
  }

  return Response.json(ParticipantContactLinksResponseSchema.parse(links));
}
