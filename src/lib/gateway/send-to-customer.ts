// The Customer Message Gateway. Every message to a
// customer comes through sendToCustomer, which can drop, delay, merge or hold
// it, applying the rules in this order:
//   C1 settings · C2 recipient · C3 dedupe · C4 debounce · C5 quiet hours ·
//   C6 daily cap · C7 content guard · C8 record.
// Every outcome writes a comms.customer_sends row, so what a customer got
// (or why they didn't) is always on record.

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import type { CustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";
import { checkCustomerText } from "@/lib/gateway/content-guard";
import { buildDedupeKey, DEDUPE_WINDOW_MS } from "@/lib/gateway/dedupe";
import {
  AUTOMATED_KINDS,
  DEBOUNCED_KINDS,
  KIND_SETTING,
  QUIET_EXEMPT_KINDS,
  type GatewayKind,
} from "@/lib/gateway/kinds";
import { quietHoursSendAt, type QuietWindow } from "@/lib/gateway/quiet-hours";
import type { RecipientCheck } from "@/lib/gateway/recipient";
import type { CustomerSendRow, GatewayStore } from "@/lib/gateway/store";
import type {
  GatewayDocumentPayload,
  GatewayEmailPayload,
  GatewaySmsPayload,
  TransportInput,
  TransportResult,
} from "@/lib/gateway/transport";

export const DEBOUNCE_MS = 3 * 60 * 1000;
export const TRANSPORT_ERROR = "transport_error";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** comms.messages ids are UUIDs; a Blooio sid or other handle goes to externalId. */
function splitMessageId(
  messageId: string | null,
  externalId: string | null,
): { messageId: string | null; externalId: string | null } {
  if (messageId && !UUID_RE.test(messageId)) return { messageId: null, externalId: externalId ?? messageId };
  return { messageId, externalId };
}
/** An app re-entry of a job comms already announced (same customer, near start). */
export const SLOT_NOTICE_WINDOW_MS = 2 * 60 * 60 * 1000;
export const SLOT_MATCH_MS = 30 * 60 * 1000;
const SLOT_NOTICE_KINDS: GatewayKind[] = ["calendar_invite", "booking_confirmation"];
/** Notices a later change about the same booking makes stale. */
const BOOKING_NOTICE_KINDS: GatewayKind[] = ["calendar_invite", "invite_update", "booking_confirmation"];
export const DAILY_AUTOMATED_CAP = 3;

export type GatewayStatus = "sent" | "deferred" | "merged" | "suppressed" | "held" | "admitted";

export type GatewayRequest = {
  tenantId: string;
  kind: GatewayKind;
  channel: "sms" | "email";
  /** E.164 phone for sms, email address for email. */
  to: string;
  body: string;
  subject?: string | null;
  conversationId?: string | null;
  customerActorId?: string | null;
  /** public.customers.id (CRM). */
  customerId?: string | null;
  bookingId?: string | null;
  /** Appointment slot a booking notice is about (wall-clock ISO), for C3/C4. */
  slot?: string | null;
  /** When the customer text this answers arrived (C5 reply grace). */
  inReplyToInboundAt?: Date | null;
  /**
   * The owner asked for this exact send: their message toggles and the
   * automated-message rules (quiet hours, daily cap) don't apply.
   */
  ownerRequested?: boolean;
  /** Owner can "stop" it within this many seconds. */
  holdSeconds?: number;
  /** Overrides the setting KIND_SETTING picks (a dashboard notice names its own). */
  messageType?: CustomerCommunicationCatalogId | null;
  /** The caller already applied the owner's setting (the reply path's own gate). */
  skipSettings?: boolean;
  /**
   * false: the caller sends with its own transport (group texts, link
   * previews). A message that may go now comes back "admitted"; report how it
   * went with finishAdmittedSend. Deferred ones are still delivered here.
   */
  deliver?: boolean;
  /** Recipient key when `to` is not a person, e.g. a group thread. */
  recipientKey?: string;
  /**
   * Overrides whether this counts as automated. A text the owner
   * typed or tapped in the dashboard is not automated even if its kind is.
   */
  automated?: boolean;
  /** A cancellation: pending invites and updates for this booking are dropped. */
  supersedesPending?: boolean;
  sms?: GatewaySmsPayload;
  email?: GatewayEmailPayload;
  /** The send is this quote or invoice (delivered by the document sender). */
  document?: GatewayDocumentPayload;
  now?: Date;
};

export type GatewayResult = {
  status: GatewayStatus;
  /** Why it did not go out as asked; "sent" when it did. */
  reason: string;
  sendId: string | null;
  messageId: string | null;
  externalId?: string | null;
  threadId?: string | null;
  sendAt?: string;
  /** The channel failed (worth a retry), as opposed to a rule stopping it. */
  failed?: boolean;
};

type SettingsDecision =
  | { outcome: "send" }
  | { outcome: "defer"; sendAt: Date; reason: string }
  | { outcome: "block"; reason: string };

export type GatewayDeps = {
  store: GatewayStore;
  resolveSettings(input: {
    tenantId: string;
    channel: "sms" | "email";
    messageType: CustomerCommunicationCatalogId;
    customerId: string | null;
    bookingId: string | null;
    phone: string | null;
    email: string | null;
    now: Date;
  }): Promise<SettingsDecision>;
  checkRecipient(input: {
    tenantId: string;
    bookingId: string;
    customerId: string | null;
    recipient: string;
  }): Promise<RecipientCheck>;
  quietWindow(tenantId: string): Promise<QuietWindow>;
  scheduleDelivery(sendId: string, sendAt: Date): Promise<void>;
  transport(channel: "sms" | "email", input: TransportInput): Promise<TransportResult>;
  /** Put a held message in front of the owner (Needs You). */
  alertHeld(row: CustomerSendRow, why: string): Promise<void>;
  now(): Date;
};

function normalizeTo(channel: "sms" | "email", to: string): string | null {
  const value = to.trim();
  if (!value) return null;
  if (channel === "email") return value.includes("@") ? value.toLowerCase() : null;
  return tryNormalizePhone(value);
}

const later = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);

/** Hand a stored row to its channel and record the outcome. */
export async function deliverRow(row: CustomerSendRow, deps: GatewayDeps): Promise<GatewayResult> {
  const payload = (row.payload ?? {}) as {
    messageType?: CustomerCommunicationCatalogId | null;
    sms?: GatewaySmsPayload;
    email?: GatewayEmailPayload;
    document?: GatewayDocumentPayload;
    ownerRequested?: boolean;
  };
  let result: TransportResult;
  try {
    result = await deps.transport(row.channel === "email" ? "email" : "sms", {
      sendId: row.id,
      kind: row.kind,
      tenantId: row.tenantId,
      conversationId: row.conversationId,
      customerActorId: row.customerActorId,
      customerId: row.customerId,
      bookingId: row.bookingId,
      recipient: row.recipient,
      body: row.body,
      subject: row.subject,
      messageType: payload.messageType ?? null,
      ...(payload.sms ? { sms: payload.sms } : {}),
      ...(payload.email ? { email: payload.email } : {}),
      ...(payload.document ? { document: payload.document } : {}),
      ...(payload.ownerRequested ? { ownerRequested: true } : {}),
    });
  } catch (err) {
    // Not live any more, so a retry is not mistaken for a duplicate; the throw
    // reaches the caller (or Inngest), which retries as before the gateway.
    logger.error("gateway.transport_threw", { sendId: row.id, err: String(err) });
    await deps.store.update(row.id, { status: "failed", reason: TRANSPORT_ERROR });
    throw err;
  }

  if (result.status === "sent") {
    const ids = splitMessageId(result.messageId, result.externalId);
    await deps.store.update(row.id, { status: "sent", reason: null, ...ids });
    return {
      status: "sent",
      reason: "sent",
      sendId: row.id,
      messageId: result.messageId,
      externalId: result.externalId,
      threadId: result.threadId ?? null,
    };
  }
  if (result.status === "deferred") {
    // The channel queued it (its own policy). The queue will call the gateway
    // again when it is due, so this row hands off instead of staying live and
    // making that call look like a duplicate.
    await deps.store.update(row.id, {
      status: "merged",
      reason: "handed_to_queue",
      ...splitMessageId(result.messageId, null),
      sendAt: result.sendAt,
    });
    return {
      status: "deferred",
      reason: "queued_by_policy",
      sendId: row.id,
      messageId: result.messageId,
      ...(result.sendAt ? { sendAt: result.sendAt.toISOString() } : {}),
    };
  }
  await deps.store.update(row.id, { status: result.status, reason: result.reason });
  return {
    status: "suppressed",
    reason: result.reason,
    sendId: row.id,
    messageId: null,
    ...(result.status === "failed" ? { failed: true } : {}),
  };
}

export async function sendToCustomer(
  req: GatewayRequest,
  deps: GatewayDeps,
): Promise<GatewayResult> {
  const now = req.now ?? deps.now();
  const recipient = req.recipientKey?.trim() || normalizeTo(req.channel, req.to);
  if (!recipient) {
    return { status: "suppressed", reason: "no_recipient", sendId: null, messageId: null };
  }

  const automated = req.automated ?? (AUTOMATED_KINDS.has(req.kind) && !req.ownerRequested);
  const messageType =
    req.ownerRequested || req.skipSettings ? null : (req.messageType ?? KIND_SETTING[req.kind]);
  const dedupeKey = buildDedupeKey({
    tenantId: req.tenantId,
    recipient,
    kind: req.kind,
    bookingId: req.bookingId,
    slot: req.slot,
    body: req.body,
    // "Request received" and "booking confirmed" are different moments.
    variant: messageType ?? req.messageType ?? null,
  });

  const record = (status: CustomerSendRow["status"], reason: string | null, extra: {
    sendAt?: Date | null;
    heldUntil?: Date | null;
  } = {}) =>
    deps.store.create({
      tenantId: req.tenantId,
      conversationId: req.conversationId ?? null,
      customerActorId: req.customerActorId ?? null,
      customerId: req.customerId ?? null,
      bookingId: req.bookingId ?? null,
      channel: req.channel,
      recipient,
      kind: req.kind,
      automated,
      status,
      reason,
      dedupeKey,
      slot: req.slot ?? null,
      body: req.body,
      subject: req.subject ?? null,
      payload: {
        messageType,
        ...(req.sms ? { sms: req.sms } : {}),
        ...(req.email ? { email: req.email } : {}),
        ...(req.document ? { document: req.document } : {}),
        ...(req.ownerRequested ? { ownerRequested: true } : {}),
      },
      sendAt: extra.sendAt ?? null,
      heldUntil: extra.heldUntil ?? null,
    });

  const stop = async (
    status: "suppressed" | "held" | "merged",
    reason: string,
    messageId: string | null = null,
  ): Promise<GatewayResult> => {
    const row = await record(status, reason);
    if (status === "held") await deps.alertHeld(row, reason).catch(() => undefined);
    logger.info("gateway.not_sent", { tenantId: req.tenantId, kind: req.kind, status, reason, sendId: row.id });
    return { status, reason, sendId: row.id, messageId };
  };

  // C1 settings: the owner's toggle for this kind. Off means nothing, and the
  // caller tells the owner.
  let sendAt = now;
  if (messageType) {
    const decision = await deps.resolveSettings({
      tenantId: req.tenantId,
      channel: req.channel,
      messageType,
      customerId: req.customerId ?? null,
      bookingId: req.bookingId ?? null,
      phone: req.channel === "sms" ? recipient : null,
      email: req.channel === "email" ? recipient : null,
      now,
    });
    if (decision.outcome === "block") {
      return stop("suppressed", decision.reason === "message_off" ? "setting_off" : decision.reason);
    }
    if (decision.outcome === "defer") sendAt = later(sendAt, decision.sendAt);
  }

  // C2 recipient: a booking text only to that booking's customer. Texts are
  // where it went wrong (one customer's notice in another's group). An email
  // invite goes to addresses the owner picked, which the booking may not list.
  if (req.bookingId && req.channel === "sms" && !req.recipientKey) {
    const check = await deps.checkRecipient({
      tenantId: req.tenantId,
      bookingId: req.bookingId,
      customerId: req.customerId ?? null,
      recipient,
    });
    if (!check.ok && check.reason === "other_customer") {
      logger.error("gateway.recipient_mismatch", {
        tenantId: req.tenantId,
        bookingId: req.bookingId,
        kind: req.kind,
      });
      return stop("held", "recipient_mismatch");
    }
  }

  // C3 dedupe: the same moment, to the same person, once per 24 hours. A
  // booking move is judged by C4 instead (11, then 12, then back to 11 must
  // send), and an agent reply is a live conversation the caller sends anyway.
  const debounced = DEBOUNCED_KINDS.has(req.kind) && Boolean(req.bookingId) && Boolean(req.slot);
  const dedupes = !debounced && req.kind !== "agent_reply";
  if (dedupes) {
    const duplicate = await deps.store.findLive(
      req.tenantId,
      dedupeKey,
      new Date(now.getTime() - DEDUPE_WINDOW_MS),
    );
    if (duplicate) {
      // A copy still waiting is a queued success for the caller; a copy that
      // went out reports its id, so a retry of the same send sees it went.
      if (duplicate.status === "deferred" && duplicate.sendAt && duplicate.sendAt.getTime() > now.getTime()) {
        const row = await record("suppressed", "duplicate");
        return {
          status: "deferred",
          reason: "duplicate_pending",
          sendId: row.id,
          messageId: null,
          sendAt: duplicate.sendAt.toISOString(),
        };
      }
      return stop("suppressed", "duplicate", duplicate.messageId);
    }
  }
  // The owner re-entered the same job in the app (a new booking id), and
  // the customer already heard about a start within 30 minutes of it.
  if (SLOT_NOTICE_KINDS.includes(req.kind) && req.slot) {
    const wanted = Date.parse(req.slot);
    const recent = await deps.store.findRecentSlotNotices(
      req.tenantId,
      recipient,
      // A correction the customer already got counts too (10pm, fixed to 10am).
      BOOKING_NOTICE_KINDS,
      new Date(now.getTime() - SLOT_NOTICE_WINDOW_MS),
    );
    const near = recent.some(
      (row) => row.slot && Math.abs(Date.parse(row.slot) - wanted) <= SLOT_MATCH_MS,
    );
    if (Number.isFinite(wanted) && near) return stop("suppressed", "duplicate_slot");
  }

  // C4 debounce: a booking change waits; a newer change replaces it, and a
  // change back to what the customer already has sends nothing.
  let reason = "sent";
  // A change or a cancellation makes every waiting notice about this booking
  // stale (an invite held overnight, an earlier move).
  if (req.bookingId && (debounced || req.supersedesPending)) {
    const pending = await deps.store.findPending(req.tenantId, req.bookingId, BOOKING_NOTICE_KINDS, recipient);
    for (const row of pending) {
      await deps.store.update(row.id, { status: "merged", reason: "superseded" });
    }
  }
  // Needs the slot: without it a move back can't be told from a move.
  if (debounced && req.bookingId) {
    const delivered = await deps.store.lastSentSlot(
      req.tenantId,
      req.bookingId,
      ["calendar_invite", "invite_update", "booking_confirmation"],
      recipient,
    );
    if (req.slot && delivered === req.slot) return stop("merged", "reverted");
    sendAt = later(sendAt, new Date(now.getTime() + DEBOUNCE_MS));
    reason = "debounce";
  }

  // The owner's window to say "stop".
  let heldUntil: Date | null = null;
  if (req.holdSeconds && req.holdSeconds > 0) {
    heldUntil = new Date(now.getTime() + req.holdSeconds * 1000);
    sendAt = later(sendAt, heldUntil);
    reason = "owner_hold";
  }

  // C5 quiet hours for automated messages, in the customer's (provider's) zone.
  // Time-anchored kinds (the 30-minute reminder before a 7am job) go when
  // they are due; moving them to 8am would land after the appointment.
  if (automated && !QUIET_EXEMPT_KINDS.has(req.kind)) {
    const quietAt = quietHoursSendAt({
      at: sendAt,
      window: await deps.quietWindow(req.tenantId),
      automated,
      inReplyToInboundAt: req.inReplyToInboundAt ?? null,
    });
    if (quietAt.getTime() > sendAt.getTime()) {
      sendAt = quietAt;
      reason = "quiet_hours";
    }
  }

  // C6 daily cap on automated messages per customer.
  if (automated) {
    const count = await deps.store.countAutomated(
      req.tenantId,
      recipient,
      new Date(now.getTime() - 24 * 60 * 60 * 1000),
    );
    if (count >= DAILY_AUTOMATED_CAP) return stop("held", "daily_cap");
  }

  // C7 content guard: internal wording never reaches a customer.
  const hit = checkCustomerText(req.body);
  if (hit) {
    logger.error("gateway.content_guard", { tenantId: req.tenantId, kind: req.kind, phrase: hit.phrase });
    return stop("held", `content_guard:${hit.phrase}`);
  }

  // C8 record, then send now or at sendAt.
  const deferred = sendAt.getTime() > now.getTime();
  const row = await record("deferred", deferred ? reason : "sending", {
    sendAt: deferred ? sendAt : now,
    heldUntil,
  });
  // Two identical requests at the same moment both pass the C3 read above;
  // only the earliest row with the key may go.
  const first = dedupes
    ? await deps.store.findEarliestLive(req.tenantId, dedupeKey, new Date(now.getTime() - DEDUPE_WINDOW_MS))
    : null;
  if (first && first.id !== row.id) {
    await deps.store.update(row.id, { status: "suppressed", reason: "duplicate" });
    return { status: "suppressed", reason: "duplicate", sendId: row.id, messageId: null };
  }
  if (deferred) {
    await deps.scheduleDelivery(row.id, sendAt);
    return { status: "deferred", reason, sendId: row.id, messageId: null, sendAt: sendAt.toISOString() };
  }
  if (req.deliver === false) {
    return { status: "admitted", reason: "admitted", sendId: row.id, messageId: null };
  }
  return deliverRow(row, deps);
}

/** Record how a caller-transported ("admitted") send went. */
export async function finishAdmittedSend(
  sendId: string,
  outcome: { ok: true; messageId?: string | null; externalId?: string | null } | { ok: false; reason: string },
  deps: Pick<GatewayDeps, "store">,
): Promise<void> {
  await deps.store.update(
    sendId,
    outcome.ok
      ? { status: "sent", reason: null, messageId: outcome.messageId ?? null, externalId: outcome.externalId ?? null }
      : { status: "failed", reason: outcome.reason },
  );
}

/** Deliver a deferred row when its time comes, unless it was merged or cancelled. */
export async function deliverDeferredSend(sendId: string, deps: GatewayDeps): Promise<GatewayResult> {
  const row = await deps.store.findById(sendId);
  if (!row) return { status: "suppressed", reason: "not_found", sendId, messageId: null };
  // A transport error is retried (Inngest re-runs this step); anything else
  // that is no longer waiting was merged, cancelled or already went.
  const retryable = row.status === "failed" && row.reason === TRANSPORT_ERROR;
  if (row.status !== "deferred" && !retryable) {
    return { status: row.status === "merged" ? "merged" : "suppressed", reason: row.reason ?? row.status, sendId, messageId: row.messageId };
  }
  // Two moves that raced past C4 both defer; only the newest may go.
  if (row.bookingId && DEBOUNCED_KINDS.has(row.kind)) {
    const newer = await deps.store.findNewerNotice(row);
    if (newer) {
      await deps.store.update(row.id, { status: "merged", reason: "superseded" });
      return { status: "merged", reason: "superseded", sendId, messageId: null };
    }
  }
  const now = deps.now();
  // Never before the owner's hold is up, so "cancel" always has its minute.
  const dueAt = row.heldUntil && (!row.sendAt || row.heldUntil > row.sendAt) ? row.heldUntil : row.sendAt;
  const slack = row.heldUntil ? 0 : 1000;
  if (dueAt && dueAt.getTime() > now.getTime() + slack) {
    // Woken early (a retry); try again at the right time.
    await deps.scheduleDelivery(row.id, dueAt);
    return { status: "deferred", reason: row.reason ?? "deferred", sendId, messageId: null, sendAt: dueAt.toISOString() };
  }
  // Take the row before sending: a "cancel" that lands now either wins (and
  // nothing goes) or loses (and the owner is not told it was stopped).
  if (row.status === "deferred" && !(await deps.store.claimForDelivery(row.id))) {
    return { status: "suppressed", reason: "no_longer_waiting", sendId, messageId: null };
  }
  return deliverRow(row, deps);
}

/** E1 "stop": cancel the owner's sends still inside their hold. Returns what was stopped. */
export async function cancelHeldSends(
  input: { tenantId: string; recipient?: string | null },
  deps: GatewayDeps,
): Promise<CustomerSendRow[]> {
  const rows = await deps.store.findHeld(input.tenantId, input.recipient ?? null, deps.now());
  const stopped: CustomerSendRow[] = [];
  for (const row of rows) {
    // Only what delivery hasn't taken yet: never "stopped" for a send in flight.
    if (await deps.store.cancelIfWaiting(row.id, "owner_stopped")) stopped.push(row);
  }
  return stopped;
}
