// GET/POST /api/inbox/reschedule-draft
//
// Village inbox navigates with requestId only. This route loads the stored
// draft from Village through a signed API, ensures the customer_group without
// sending, and (POST) sends that stored draft as the group opener.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  isInboxRescheduleDraftError,
  loadInboxRescheduleDraft,
  sendInboxRescheduleDraft,
} from "@/lib/inbox/reschedule-draft";
import {
  InboxRescheduleDraftResponseSchema,
  InboxRescheduleDraftSendResponseSchema,
} from "@/lib/inbox/types";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const RequestIdSchema = z.string().uuid();

function readRequestId(source: unknown): string | null {
  const parsed = RequestIdSchema.safeParse(source);
  return parsed.success ? parsed.data : null;
}

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const url = new URL(req.url);
  const requestId = readRequestId(url.searchParams.get("requestId"));
  if (!requestId) {
    return Response.json({ error: "requestId is required" }, { status: 400 });
  }

  try {
    const result = await loadInboxRescheduleDraft({
      tenantId: auth.tenantId,
      requestId,
    });
    if (isInboxRescheduleDraftError(result)) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(
      InboxRescheduleDraftResponseSchema.parse({
        requestId: result.requestId,
        conversationId: result.conversationId,
        draftText: result.draftText,
        jobDayId: result.jobDayId,
        status: result.status,
        pendingOpener: result.pendingOpener,
      }),
    );
  } catch (err) {
    logger.error("inbox.reschedule_draft.load_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json({ error: "Could not load the reschedule draft" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = z
    .object({
      requestId: RequestIdSchema,
    })
    .safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await sendInboxRescheduleDraft({
      tenantId: auth.tenantId,
      requestId: parsed.data.requestId,
    });
    if (isInboxRescheduleDraftError(result)) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(
      InboxRescheduleDraftSendResponseSchema.parse({
        requestId: result.requestId,
        conversationId: result.conversationId,
        draftText: result.draftText,
        jobDayId: result.jobDayId,
        status: result.status,
        pendingOpener: result.pendingOpener,
        sent: true,
        messageSid: result.messageSid,
      }),
    );
  } catch (err) {
    logger.error("inbox.reschedule_draft.send_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json({ error: "Could not send the reschedule draft" }, { status: 500 });
  }
}
