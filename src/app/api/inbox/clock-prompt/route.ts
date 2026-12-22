// POST /api/inbox/clock-prompt
//
// Village asks comms to deliver one clock-in prompt for a JobDay. The body
// copy is owned here. Returns conversation, local message, and Blooio ids.

import { z } from "zod";

import { deliverClockPromptMessage } from "@/lib/delivery/clock-prompt";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const ClockPromptBodySchema = z.object({
  bookingId: z.string().uuid(),
  jobDayId: z.string().uuid(),
  scheduledStartSnapshot: z.string().min(1),
  crewPhonesE164: z.array(z.string().min(1)).min(1),
  idempotencyKey: z.string().min(1).max(200),
  scope: z.enum(["group", "late_assignee"]).default("group"),
  lateAssigneePhoneE164: z.string().min(1).optional(),
  lateAssigneeCrewMemberId: z.string().uuid().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = ClockPromptBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await deliverClockPromptMessage({
      tenantId: auth.tenantId,
      ...parsed.data,
    });
    if (!result.ok) {
      return Response.json({ error: result.reason }, { status: 502 });
    }
    return Response.json({
      conversationId: result.conversationId,
      messageId: result.messageId,
      externalMessageId: result.externalMessageId,
    });
  } catch (err) {
    logger.error("inbox.clock_prompt.send_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
