import { inngest } from "@/lib/inngest";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { setThreadEmailCcPreference } from "@/lib/inbox/queries";
import {
  InboxThreadCcPatchResponseSchema,
  InboxThreadCcPatchSchema,
} from "@/lib/inbox/types";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => null);
  const parsed = InboxThreadCcPatchSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const updated = await setThreadEmailCcPreference(
    auth.tenantId,
    id,
    parsed.data.ccProviderOnThread,
  );
  if (!updated) {
    return Response.json({ error: "Thread not found" }, { status: 404 });
  }

  if (updated.handoffQueued) {
    try {
      await inngest.send({
        name: "comms/inbox.cc-handoff",
        data: {
          tenantId: auth.tenantId,
          threadId: id,
        },
      });
    } catch {
      return Response.json(
        {
          error:
            "CC preference saved, but the introduction email could not be queued. Try toggling CC off and on again.",
        },
        { status: 503 },
      );
    }
  }

  return Response.json(InboxThreadCcPatchResponseSchema.parse(updated));
}
