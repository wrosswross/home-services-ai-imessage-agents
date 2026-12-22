// POST /api/inbox/operational-sms
//
// Delivers parent/minor/house operational SMS that is NOT a customer relationship
// (parent consent invites, minor approval notices, other ops texts). Persistence
// + suppression go through deliverOperationalSms → dispatchToCustomer /
// deliverCustomerSms so messages hit the ledger via getSmsSenderAddress + Blooio.
//
// Note: parent_consent upserts ActorKind "parent" when the phone is
// new, but conversation cold-start still uses homeowner_dm. A dedicated parent_dm
// cold-start can land later without changing this endpoint contract.

import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { deliverOperationalSms } from "@/lib/delivery/deliver-operational-sms";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const SendBodySchema = z.object({
  phoneE164: z.string().min(1),
  body: z.string().min(1),
  idempotencyKey: z.string().min(1),
  purpose: z.enum(["parent_consent", "minor_approval", "operational"]),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const raw = await req.json().catch(() => ({}));
  const parsed = SendBodySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await deliverOperationalSms({
      tenantId: auth.tenantId,
      phoneE164: parsed.data.phoneE164,
      body: parsed.data.body,
      idempotencyKey: parsed.data.idempotencyKey,
      purpose: parsed.data.purpose,
    });
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.operational_sms.send_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    return Response.json(
      { ok: false, reason: "internal_error" },
      { status: 500 },
    );
  }
}
