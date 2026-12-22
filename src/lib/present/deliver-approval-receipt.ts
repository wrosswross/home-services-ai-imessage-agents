import { dispatchToCustomer } from "@/lib/delivery/dispatch-to-customer";
import { findIdempotentDispatch } from "@/lib/delivery/dispatch-idempotency";
import { resolveOrCreateCustomerActor } from "@/lib/identity/resolve-or-create-actor";
import { logger } from "@/lib/logger";
import {
  composeApprovalReceipt,
  composePlanApprovalReceipt,
  type PlanApprovalReceiptInput,
} from "@/lib/present/approval-receipt-copy";
import {
  loadApprovalReceipt,
  type ApprovalReceiptFailReason,
  type LoadedApprovalReceipt,
} from "@/lib/present/load-approval-receipt";
import {
  maskDestination,
  type ApprovalReceiptChannel,
} from "@/lib/present/mask-destination";

export type ApprovalReceiptDeliveryResult = {
  queued: boolean;
  channel: ApprovalReceiptChannel | null;
  maskedDestination: string | null;
  reason?: ApprovalReceiptFailReason | "customer_unreachable" | "dispatch_failed";
};

function queuedResult(
  channel: ApprovalReceiptChannel,
  value: string,
): ApprovalReceiptDeliveryResult {
  return {
    queued: true,
    channel,
    maskedDestination: maskDestination(channel, value),
  };
}

function mapDispatchChannel(
  channel: "sms" | "email",
): ApprovalReceiptChannel {
  return channel === "sms" ? "phone" : "email";
}

function destinationForReplay(
  loaded: LoadedApprovalReceipt | null,
  cachedChannel: "sms" | "email",
): { channel: ApprovalReceiptChannel; value: string } | null {
  const channel = mapDispatchChannel(cachedChannel);
  if (loaded && loaded.destination.channel === channel) {
    return loaded.destination;
  }
  if (loaded) return loaded.destination;
  return null;
}

/**
 * Re-read Village Present state, compose a truthful approval receipt, and
 * deliver it on the customer's phone (AgentMail email only when no phone).
 * Idempotent on the caller-supplied key via comms.conversation_events.
 */
export async function deliverApprovalReceipt(opts: {
  tenantId: string;
  sessionId: string;
  idempotencyKey: string;
  /** Village's facts for a plan sign-up. */
  plan?: Omit<PlanApprovalReceiptInput, "token"> | null;
}): Promise<ApprovalReceiptDeliveryResult> {
  const cached = await findIdempotentDispatch(
    opts.tenantId,
    opts.idempotencyKey,
  );
  const loaded = await loadApprovalReceipt({
    tenantId: opts.tenantId,
    sessionId: opts.sessionId,
  });

  if (cached) {
    const dest = loaded.ok
      ? destinationForReplay(loaded.data, cached.channel)
      : null;
    if (dest) return queuedResult(dest.channel, dest.value);
    return {
      queued: true,
      channel: mapDispatchChannel(cached.channel),
      maskedDestination: null,
    };
  }

  if (!loaded.ok) {
    return {
      queued: false,
      channel: null,
      maskedDestination: null,
      reason: loaded.reason,
    };
  }

  const data = loaded.data;
  // A plan reads as a sign-up; the plan facts count only on a session that
  // really made a plan, so a one-time approval never claims one.
  const body =
    opts.plan && data.agreementId
      ? composePlanApprovalReceipt({ ...opts.plan, token: data.token })
      : composeApprovalReceipt({
          optionName: data.optionName,
          oneTimeCents: data.oneTimeCents,
          recurringCents: data.recurringCents,
          approvalReference: data.approvalReference,
          token: data.token,
          providerName: data.providerName,
        });

  const actor = await resolveOrCreateCustomerActor(
    data.destination.channel === "phone"
      ? { phone: data.destination.value }
      : { email: data.destination.value },
  );
  if (!actor) {
    return {
      queued: false,
      channel: null,
      maskedDestination: null,
      reason: "missing_destination",
    };
  }

  // Phone is the product path. Email is only the existing AgentMail fallback
  // when the customer has no phone on the presentation/quote/customer rows.
  const channelPreference =
    data.destination.channel === "phone" ? "sms" : "email";

  const sent = await dispatchToCustomer({
    tenantId: opts.tenantId,
    customerActorId: actor.id,
    body,
    channelPreference,
    idempotencyKey: opts.idempotencyKey,
    subject:
      channelPreference === "email" ? "Your approval receipt" : undefined,
    messageType: "approvalReceipt",
  });

  if (!sent.ok) {
    logger.warn("present.approval_receipt.dispatch_failed", {
      tenantId: opts.tenantId,
      sessionId: opts.sessionId,
      reason: sent.reason,
    });
    return {
      queued: false,
      channel: null,
      maskedDestination: null,
      reason:
        sent.reason === "customer_unreachable"
          ? "customer_unreachable"
          : "dispatch_failed",
    };
  }

  return queuedResult(mapDispatchChannel(sent.channel), data.destination.value);
}
