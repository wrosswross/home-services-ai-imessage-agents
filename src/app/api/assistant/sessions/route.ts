// App assistant sessions: create (POST) and list (GET). Behind the BFF HMAC
// auth like all inbox APIs; the village app proxies here server-to-server.

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { createAppSession, listAppSessions } from "@/lib/assistant/sessions";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const session = await createAppSession(auth.tenantId);
  if (!session) {
    return Response.json(
      { error: "No provider actor found for this tenant" },
      { status: 404 },
    );
  }

  return Response.json(session, { status: 201 });
}

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const sessions = await listAppSessions(auth.tenantId);
  return Response.json({ sessions });
}
