// Deliver an outbound operational SMS that is NOT a customer relationship:
// parent consent invites, minor-approval notices, and other house/ops texts.
//
// Reuse dispatchToCustomer / deliverCustomerSms so messages hit
// getSmsSenderAddress, known-contacts reachability, suppression, and the
// message/ledger path. Cold-start still opens a homeowner_dm thread today;
// parent_dm conversation cold-start can improve later without changing this API.

import {
  dispatchToCustomer,
  type DispatchToCustomerResult,
} from "@/lib/delivery/dispatch-to-customer";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";

export type OperationalSmsPurpose =
  | "parent_consent"
  | "minor_approval"
  | "operational";

export type DeliverOperationalSmsResult =
  | DispatchToCustomerResult
  | { ok: false; reason: "invalid_phone" };

export async function deliverOperationalSms(opts: {
  tenantId: string;
  phoneE164: string;
  body: string;
  idempotencyKey: string;
  purpose: OperationalSmsPurpose;
}): Promise<DeliverOperationalSmsResult> {
  if (opts.purpose !== "parent_consent") {
    // minor_approval / operational: homeowner (or existing phone) actor via the
    // shared customer SMS helper.
    return deliverCustomerSms({
      tenantId: opts.tenantId,
      phoneE164: opts.phoneE164,
      body: opts.body,
      idempotencyKey: opts.idempotencyKey,
    });
  }

  const normalized = tryNormalizePhone(opts.phoneE164);
  if (!normalized) return { ok: false, reason: "invalid_phone" };

  // Prefer a parent Actor when creating; leave an existing phone actor's kind
  // alone (mirrors record-consent) so we never overwrite homeowner/crew.
  let actor = await prisma.actor.findUnique({
    where: { phoneE164: normalized },
    select: { id: true },
  });
  if (!actor) {
    actor = await prisma.actor.create({
      data: { kind: "parent", phoneE164: normalized, intakeVersion: 1 },
      select: { id: true },
    });
  }

  return dispatchToCustomer({
    tenantId: opts.tenantId,
    customerActorId: actor.id,
    body: opts.body,
    channelPreference: "sms",
    idempotencyKey: opts.idempotencyKey,
  });
}
