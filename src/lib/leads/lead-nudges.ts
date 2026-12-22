// Vinny's text nudges on quoted leads, run by
// sweep-open-loops every 30 minutes. Village says which open leads sit at
// Quoted with a quote 3 to 40 days old; follow-up-decision.ts says what is
// due; this sends it.
//
// Every nudge goes through deliverCustomerSms, so the Customer Message
// Gateway applies the send gate (the owner's leadQuoteNudges setting, STOP,
// quiet hours, daily cap, dedupe, content guard) like any automated customer
// text. Its idempotency key is one per lead, quote and day, and the dispatch
// marker it leaves (with its time) is how a later sweep knows the nudge went.
// quote-follow-up.ts (email) is separate.
//
// Where it goes: the lead's direct thread with the business when there is one
// (firstReplyMode direct, docs/switchboard.md), else the customer's existing
// group with the owner, else one 1:1 text. A nudge never opens a group text.

import { Prisma } from "@prisma/client";

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { ensureDirectCustomerThread, findDirectThreadForCustomer } from "@/lib/delivery/direct-customer-thread";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { dayKeyInTimezone } from "@/lib/inbox/needs-you-sms-digest";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { resolveCustomerMessageEnabled } from "@/lib/provider/customer-communication-policy";
import * as providerData from "@/lib/provider/provider-data";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { listFollowUpLeads, type LeadView } from "@/lib/village/leads-client";

import { decideLeadFollowUp, LEAD_NUDGE_DAYS } from "./follow-up-decision";
import { hasGoneQuietTask, raiseGoneQuietTask } from "./gone-quiet-task";
import { tracksLeads } from "./lead-activity";
import { composeLeadNudge, type LeadNudgeDay } from "./nudge-copy";

export type LeadFollowUpRun = { nudged: number; askedOwner: number; skipped: number };

type NudgeDispatch = { conversationId: string; customerActorId: string | null; createdAt: Date };

/** One key per lead, quote and nudge day. */
export function leadNudgeKey(leadId: string, quoteId: string, day: LeadNudgeDay): string {
  return `lead-nudge:${leadId}:${quoteId}:${day}`;
}

/** Tenants with an open lead, read straight from public.provider_leads. */
export async function findLeadFollowUpTenants(now: Date = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
  try {
    const rows = await prisma.$queryRaw<Array<{ tenant_id: string }>>(
      Prisma.sql`
        SELECT DISTINCT provider_profile_id::text AS tenant_id
        FROM public.provider_leads
        WHERE outcome IS NULL
          AND booked_at IS NULL
          AND created_at >= ${since.toISOString()}::timestamptz
      `,
    );
    return rows.map((r) => r.tenant_id).filter(tracksLeads);
  } catch (err) {
    // The leads table belongs to the records schema; until it is
    // applied there is nothing to nudge.
    logger.warn("lead_follow_ups.tenants_unavailable", {
      err: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/** The dispatch marker for a nudge: where it went and when, once it went. */
export async function findNudgeDispatch(tenantId: string, key: string): Promise<NudgeDispatch | null> {
  return prisma.conversationEvent.findFirst({
    where: { tenantId, metadata: { path: ["dispatchIdempotencyKey"], equals: key } },
    orderBy: { createdAt: "desc" },
    select: { conversationId: true, customerActorId: true, createdAt: true },
  });
}

/** When each nudge for this lead's quote went out. */
export async function loadSentNudges(
  tenantId: string,
  leadId: string,
  quoteId: string,
): Promise<Map<LeadNudgeDay, NudgeDispatch>> {
  const sent = new Map<LeadNudgeDay, NudgeDispatch>();
  for (const day of LEAD_NUDGE_DAYS) {
    const marker = await findNudgeDispatch(tenantId, leadNudgeKey(leadId, quoteId, day));
    if (marker) sent.set(day, marker);
  }
  return sent;
}

/**
 * When the customer last texted one of this business's threads since `since`
 * (its own threads, or a shared-number thread linked to it). Village may not
 * have that text on the lead yet; this keeps Vinny from nudging someone who
 * already wrote back.
 */
export async function lastCustomerTextSince(
  tenantId: string,
  phone: string | null,
  since: Date,
): Promise<string | null> {
  const phoneE164 = phone ? tryNormalizePhone(phone) : null;
  if (!phoneE164) return null;
  const actor = await prisma.actor.findUnique({ where: { phoneE164 }, select: { id: true } });
  if (!actor) return null;
  const message = await prisma.message.findFirst({
    where: {
      direction: "inbound",
      authorActorId: actor.id,
      createdAt: { gt: since },
      conversation: {
        OR: [{ tenantId }, { linkedProviderProfileId: tenantId }],
        participants: { some: { actorId: actor.id } },
      },
    },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return message?.createdAt.toISOString() ?? null;
}

/**
 * Which thread the nudge goes on. A skip reason when there is no safe 1:1
 * thread and no group already open: a nudge never opens a group text.
 */
async function nudgeThread(
  tenantId: string,
  phoneE164: string,
): Promise<{ directConversationId: string | null } | { skip: string }> {
  const direct = await findDirectThreadForCustomer({ tenantId, customerPhoneE164: phoneE164 });
  if (direct) return { directConversationId: direct.conversationId };

  const actor = await prisma.actor.findUnique({ where: { phoneE164 }, select: { id: true } });
  if (!actor) return { skip: "no_customer_thread" };

  // An open group with the owner: the gateway's group-first send reuses it.
  const group = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "customer_group",
      active: true,
      participants: { some: { actorId: actor.id, removedAt: null } },
    },
    select: { id: true },
  });
  if (group) return { directConversationId: null };

  const thread = await ensureDirectCustomerThread({
    tenantId,
    customerActorId: actor.id,
    customerPhoneE164: phoneE164,
    leadId: null,
  });
  return thread.ok ? { directConversationId: thread.conversationId } : { skip: thread.reason };
}

/**
 * Leave a line on the ConversationEvent spine so Vinny's briefing shows the
 * nudge, once per nudge. Runs right after a send and again on later sweeps,
 * so a nudge the gateway held for quiet hours gets its line once it went.
 */
export async function ensureNudgeMirrored(input: {
  tenantId: string;
  lead: Pick<LeadView, "id" | "customerName" | "quote">;
  day: LeadNudgeDay;
  key: string;
  marker: NudgeDispatch;
}): Promise<boolean> {
  const existing = await prisma.conversationEvent.findFirst({
    where: { tenantId: input.tenantId, metadata: { path: ["leadNudgeKey"], equals: input.key } },
    select: { id: true },
  });
  if (existing) return false;
  await prisma.conversationEvent.create({
    data: {
      tenantId: input.tenantId,
      conversationId: input.marker.conversationId,
      customerActorId: input.marker.customerActorId,
      kind: "status_change",
      summary: `Vinny nudged ${input.lead.customerName} by text about their quote (day ${input.day}).`,
      metadata: {
        leadId: input.lead.id,
        quoteId: input.lead.quote?.id ?? null,
        leadEvent: "quote_nudge",
        leadNudgeKey: input.key,
        day: input.day,
      },
    },
  });
  return true;
}

/**
 * The gateway did not send this nudge earlier in the owner's day (held,
 * suppressed, deferred, failed). Trying again every 30 minutes would only
 * write another suppressed row, or raise another held-message item, so the
 * lead waits for tomorrow.
 */
export async function nudgeBlockedToday(
  tenantId: string,
  key: string,
  timezone: string,
  now: Date,
): Promise<boolean> {
  const row = await prisma.customerSend.findFirst({
    where: {
      tenantId,
      createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
      status: { not: "sent" },
      payload: { path: ["sms", "idempotencyKey"], equals: key },
    },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row !== null && dayKeyInTimezone(row.createdAt, timezone) === dayKeyInTimezone(now, timezone);
}

/**
 * A thread of this business for the Needs You item. Needs You items belong to
 * the business's own threads, but on the shared number the nudge went out on a
 * house-tenant thread linked to it, so fall back to the customer's group with
 * the business, then to the owner's own thread with Vinny.
 */
async function taskConversationId(
  tenantId: string,
  where: { conversationId: string; customerActorId: string | null },
): Promise<string | null> {
  const own = await prisma.conversation.findFirst({
    where: { id: where.conversationId, tenantId, active: true },
    select: { id: true },
  });
  if (own) return own.id;
  if (where.customerActorId) {
    const shared = await prisma.conversation.findFirst({
      where: { tenantId, active: true, participants: { some: { actorId: where.customerActorId, removedAt: null } } },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    if (shared) return shared.id;
  }
  const ownerThread = await prisma.conversation.findFirst({
    where: { tenantId, mode: "provider_dm", active: true },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });
  return ownerThread?.id ?? null;
}

/** One tenant's nudges and went-quiet items. Never throws for one bad lead. */
export async function runLeadFollowUpsForTenant(tenantId: string, now: Date = new Date()): Promise<LeadFollowUpRun> {
  const run: LeadFollowUpRun = { nudged: 0, askedOwner: 0, skipped: 0 };
  if (!tracksLeads(tenantId)) return run;

  const res = await listFollowUpLeads(tenantId);
  if (!res.ok) {
    logger.warn("lead_follow_ups.list_failed", { tenantId, status: res.status, code: res.code });
    return run;
  }
  if (res.leads.length === 0) return run;

  const timezone = await getProviderTimezone(tenantId);
  const prefs = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { channelPolicy: true },
  });
  // The owner's toggle, read before anything is attempted: off means no
  // gateway call (and no suppressed row) for any lead.
  const nudgesOn = resolveCustomerMessageEnabled(prefs?.channelPolicy ?? {}, "leadQuoteNudges", "text");
  let businessName: string | null | undefined;

  for (const lead of res.leads) {
    const quote = lead.quote;
    if (!quote) continue;
    try {
      const sent = await loadSentNudges(tenantId, lead.id, quote.id);
      for (const [day, marker] of sent) {
        await ensureNudgeMirrored({ tenantId, lead, day, key: leadNudgeKey(lead.id, quote.id, day), marker });
      }
      const askedOwner = sent.size > 0 ? await hasGoneQuietTask(tenantId, lead.id, quote.id) : false;
      const wrote = await lastCustomerTextSince(tenantId, lead.customerPhone, new Date(quote.sentAt));
      const decision = decideLeadFollowUp({
        lead: wrote ? { ...lead, lastCustomerAt: wrote } : lead,
        sent: new Map([...sent].map(([day, marker]) => [day, marker.createdAt] as const)),
        askedOwner,
        now,
        timezone,
      });

      if (decision.action === "nudge") {
        const key = leadNudgeKey(lead.id, quote.id, decision.day);
        if (!nudgesOn || (await nudgeBlockedToday(tenantId, key, timezone, now))) {
          run.skipped += 1;
          continue;
        }
        const phone = tryNormalizePhone(lead.customerPhone ?? "");
        const thread = phone ? await nudgeThread(tenantId, phone) : { skip: "invalid_phone" };
        if (!phone || "skip" in thread) {
          logger.info("lead_follow_ups.no_thread", {
            tenantId,
            leadId: lead.id,
            reason: "skip" in thread ? thread.skip : "invalid_phone",
          });
          run.skipped += 1;
          continue;
        }
        businessName ??= (await providerData.getProviderSnapshot(tenantId).catch(() => null))?.businessName ?? null;
        const result = await deliverCustomerSms({
          tenantId,
          phoneE164: phone,
          body: composeLeadNudge({
            day: decision.day,
            customerName: lead.customerName,
            businessName,
            services: quote.services,
          }),
          idempotencyKey: key,
          messageType: "leadQuoteNudges",
          customerId: lead.customerId,
          leadActor: "vinny",
          ...(thread.directConversationId ? { directConversationId: thread.directConversationId } : {}),
        });
        if (!result.ok) {
          logger.info("lead_follow_ups.nudge_not_sent", { tenantId, leadId: lead.id, reason: result.reason });
          run.skipped += 1;
          continue;
        }
        // A nudge the gateway held for later gets its line on a later sweep.
        const marker = await findNudgeDispatch(tenantId, key);
        if (marker) await ensureNudgeMirrored({ tenantId, lead, day: decision.day, key, marker });
        run.nudged += 1;
        continue;
      }

      if (decision.action === "gone_quiet") {
        const where = sent.get(7) ?? sent.get(3) ?? null;
        const conversationId = where ? await taskConversationId(tenantId, where) : null;
        if (!where || !conversationId) {
          run.skipped += 1;
          continue;
        }
        const raised = await raiseGoneQuietTask({
          tenantId,
          lead,
          quietDays: decision.quietDays,
          nudges: decision.nudges,
          conversationId,
          customerActorId: where.customerActorId,
        });
        if (raised.ok) run.askedOwner += 1;
        else run.skipped += 1;
        continue;
      }
      run.skipped += 1;
    } catch (err) {
      run.skipped += 1;
      logger.error("lead_follow_ups.lead_failed", {
        tenantId,
        leadId: lead.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return run;
}
