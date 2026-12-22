// POST /api/inbox/approval-receipt
//
// Village writes the Present approval + draft quote, then hops here so comms
// can re-read public.* and text the customer a receipt on their own phone.
// Auth matches other Village→comms inbox hops (COMMS_INTERNAL_SECRET HMAC
// over "{timestamp}.{tenantId}").

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { logger } from "@/lib/logger";
import { deliverApprovalReceipt } from "@/lib/present/deliver-approval-receipt";
import type { ApprovalReceiptFailReason } from "@/lib/present/load-approval-receipt";

export const APPROVAL_RECEIPT_HANDOFF_PATH = "/api/inbox/approval-receipt";

const ApprovalReceiptSchema = z.object({
  sessionId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200),
  /** A plan sign-up's facts from Village. */
  plan: z
    .object({
      serviceName: z.string().min(1).max(200),
      frequency: z.enum(["weekly", "every_2_weeks", "every_3_weeks", "every_4_weeks", "monthly"]),
      pricePerVisitCents: z.number().int().positive(),
      firstVisitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      inHome: z.boolean(),
    })
    .optional(),
});

export function approvalReceiptIdempotencyKey(sessionId: string): string {
  return `present:${sessionId}:approval-receipt`;
}

const CLOSED_REASONS = new Set<ApprovalReceiptFailReason>([
  "session_not_found",
  "not_accepted",
  "missing_approval",
  "missing_selection",
  "missing_version",
  "invalid_option",
  "missing_draft_quote",
  "quote_not_draft",
  "tenant_mismatch",
  "missing_destination",
  "incomplete_state",
]);

function emptyReceipt(reason: string) {
  return {
    queued: false as const,
    channel: null,
    maskedDestination: null,
    reason,
  };
}

/** Auth, validate, re-read Present state, and deliver the approval receipt. */
export async function handleApprovalReceiptRequest(
  req: Request,
): Promise<Response> {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = ApprovalReceiptSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      {
        ...emptyReceipt("invalid_body"),
        error: "Invalid request body",
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  if (
    parsed.data.idempotencyKey !==
    approvalReceiptIdempotencyKey(parsed.data.sessionId)
  ) {
    return Response.json(
      {
        ...emptyReceipt("invalid_idempotency_key"),
        error: "Invalid idempotency key",
      },
      { status: 400 },
    );
  }

  try {
    const result = await deliverApprovalReceipt({
      tenantId: auth.tenantId,
      sessionId: parsed.data.sessionId,
      idempotencyKey: parsed.data.idempotencyKey,
      plan: parsed.data.plan ?? null,
    });

    if (
      !result.queued &&
      result.reason &&
      CLOSED_REASONS.has(result.reason as ApprovalReceiptFailReason)
    ) {
      return Response.json(
        { ...result, error: "Approval receipt is not ready" },
        { status: 409 },
      );
    }

    return Response.json(result);
  } catch (err) {
    logger.error("inbox.approval_receipt.failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ...emptyReceipt("internal_error"), error: "internal_error" },
      { status: 500 },
    );
  }
}
