// Sends plan renewal asks and the one reminder.
//
// Every text goes through deliverCustomerSms, so the Customer Message Gateway
// applies quiet hours (an ask due at night waits for morning), the daily cap,
// the content guard, consent and STOP suppression. A text is stamped as sent
// once the gateway has it, with its message id (the ask a yes answers); the
// idempotency key keeps a retried or doubled run from texting anyone twice.
// A text the gate refuses for good (STOP, no consent, no way to reach them)
// is stamped skipped, so it isn't retried every 30 minutes.

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { logger } from "@/lib/logger";
import { markRenewalTextSent, markRenewalTextSkipped } from "@/lib/provider/public-write";

import { recordRenewalEvent } from "./renewal-events";
import { renewalAskText, renewalReminderText } from "./renewal-copy";
import { copyInputFor, loadDueAsks, loadDueReminders, type RenewalRow } from "./renewal-rows";

export type RenewalTextOutcome = "sent" | "skipped" | "failed";

/** Gate and delivery refusals that won't change by trying again. */
export const TERMINAL_SEND_REASONS: ReadonlySet<string> = new Set([
  "suppressed",
  "sms_suppressed",
  "opted_out",
  "customer_override",
  "messaging_off",
  "message_off",
  "setting_off",
  "no_channel",
  "no_recipient",
  "customer_unreachable",
  "invalid_phone",
]);

export function renewalTextIdempotencyKey(renewalId: string, which: "notice" | "reminder"): string {
  return `plan-renewal:${renewalId}:${which}`;
}

/** Word and send one renewal text, then stamp it. */
export async function sendRenewalText(
  row: RenewalRow,
  which: "notice" | "reminder",
  now: Date,
): Promise<RenewalTextOutcome> {
  const copy = copyInputFor(row);
  if (!copy) return "skipped";
  if (!row.customerPhone?.trim()) {
    await markRenewalTextSkipped({ tenantId: row.providerProfileId, renewalId: row.id, which, reason: "no_phone" });
    return "skipped";
  }
  const body = which === "notice" ? renewalAskText(copy) : renewalReminderText(copy);

  const result = await deliverCustomerSms({
    tenantId: row.providerProfileId,
    phoneE164: row.customerPhone,
    body,
    idempotencyKey: renewalTextIdempotencyKey(row.id, which),
    messageType: "planRenewals",
    customerId: row.customerId,
  });
  if (!result.ok) {
    const terminal = TERMINAL_SEND_REASONS.has(result.reason);
    logger.warn("plan_renewal.text_failed", {
      renewalId: row.id,
      tenantId: row.providerProfileId,
      which,
      reason: result.reason,
      terminal,
    });
    if (terminal) {
      await markRenewalTextSkipped({
        tenantId: row.providerProfileId,
        renewalId: row.id,
        which,
        reason: result.reason,
      });
      return "skipped";
    }
    return "failed";
  }
  await markRenewalTextSent({
    tenantId: row.providerProfileId,
    renewalId: row.id,
    which,
    at: now,
    messageId: result.messageId || null,
  });
  await recordRenewalEvent({
    tenantId: row.providerProfileId,
    renewalId: row.id,
    moment: which === "notice" ? "ask_sent" : "reminder_sent",
    summary:
      which === "notice"
        ? `Asked ${row.customerName} to keep their ${row.planName} spot for ${row.seasonYear}`
        : `Reminded ${row.customerName} about keeping their ${row.planName} spot`,
    messageId: result.messageId || null,
    customerPhone: row.customerPhone,
    metadata: { newPriceCents: row.newPriceCents },
  });
  return "sent";
}

/**
 * A failed read must not take down the sweep it rides on (confirmations,
 * digests), for example before Village's renewal tables exist.
 */
async function failSoft(what: string, load: () => Promise<RenewalRow[]>): Promise<RenewalRow[]> {
  try {
    return await load();
  } catch (err) {
    logger.warn("plan_renewal.load_failed", {
      what,
      err: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

type DurableStep = { run: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
const passthrough: DurableStep = { run: async (_name, fn) => fn() };

/**
 * Send every ask that is due (or only the started event's own renewals), then
 * every reminder due to customers who were asked and haven't answered. One
 * durable step per text.
 */
export async function sendDueRenewalTexts(opts: {
  now?: Date;
  scope?: { providerProfileId: string; ids: readonly string[] };
  includeReminders?: boolean;
  step?: DurableStep;
}): Promise<{ asks: number; reminders: number; failed: number; skipped: number }> {
  const now = opts.now ?? new Date();
  const step = opts.step ?? passthrough;
  let asks = 0;
  let reminders = 0;
  let failed = 0;
  let skipped = 0;
  const count = (outcome: RenewalTextOutcome, sent: () => void) => {
    if (outcome === "sent") sent();
    else if (outcome === "failed") failed += 1;
    else skipped += 1;
  };

  const dueAsks = await step.run("renewal-asks-due", () =>
    failSoft("asks", () => loadDueAsks(now, opts.scope)),
  );
  for (const row of dueAsks) {
    const outcome = await step.run(`renewal-ask-${row.id}`, () =>
      sendRenewalText(reviveDates(row), "notice", now),
    );
    count(outcome, () => (asks += 1));
  }

  if (opts.includeReminders !== false) {
    const dueReminders = await step.run("renewal-reminders-due", () =>
      failSoft("reminders", () => loadDueReminders(now)),
    );
    for (const row of dueReminders) {
      const outcome = await step.run(`renewal-reminder-${row.id}`, () =>
        sendRenewalText(reviveDates(row), "reminder", now),
      );
      count(outcome, () => (reminders += 1));
    }
  }

  return { asks, reminders, failed, skipped };
}

const DATE_KEYS = [
  "noticeAt",
  "noticeSentAt",
  "remindAt",
  "reminderSentAt",
  "respondBy",
  "effectiveFrom",
  "firstVisitAt",
  "closedAt",
] as const;

/** Inngest step results come back as JSON: turn the ISO strings back into Dates. */
export function reviveDates(row: RenewalRow): RenewalRow {
  const out = { ...row } as Record<string, unknown>;
  for (const key of DATE_KEYS) {
    const v = out[key];
    if (typeof v === "string") out[key] = new Date(v);
  }
  return out as RenewalRow;
}
