// sweep-open-loops: proactive follow-up cron.
//
// Hourly at :05. It first finds which accounts have work actually due, then
// does only that work, in batches of accounts (one Inngest step per batch),
// so its cost follows the work, not the number of accounts:
//   1. Queue T-24h appointment confirmations into the outbound SMS queue
//      (the 23 to 25 hour window and each booking's reservation key make
//      hourly runs safe).
//   2. If the provider opted in, send at most one daily Needs You SMS digest
//      (open tasks from the last 7 days plus overdue commitments). Lead went
//      quiet items are left out: they wait for the owner to look.
//   3. Text nudges on quoted leads (days 3 and 7) and the lead went quiet
//      item after them (src/lib/leads/lead-nudges.ts).
//   4. Send a Meta lead ads "leads stopped" owner text that arrived outside
//      daytime hours (src/lib/inbox/lead-ads-events.ts). The item itself is
//      in the digest like any open item.
//
// A tenant that fails is logged and picked up on the next run; every chore
// works from what is still due, and each has its own duplicate guard.
//
// Guardrails: digest is opt-in, one text per local day, only 09:00–20:00
// tenant tz, and still reserved against the provider budget
// (2/day, 5/week). Per-task "Still open in your inbox…" texts are gone.
//
// Once a day (the 18:05 UTC run) it also texts claimed owners whose booking
// page gets no visitors (src/lib/growth/link-check-nudges.ts). Owners who have
// not claimed are never texted first.
//
// Every run also sends plan renewal asks that came due and the one reminder
// to customers who haven't answered (src/lib/renewals/send-renewal-texts.ts;
// the gateway holds anything due in quiet hours until morning).
//
// Every run also sends the weekly route's day-ahead texts that came due
// (src/lib/route-moves/send-route-notices.ts; the gateway holds anything due
// in quiet hours until morning).
//
// Clean-ups with no texts (stale callback requests, passed test leads) run
// once a day in sweep-daily-cleanup, below.

import { Prisma } from "@prisma/client";

import { isLinkCheckSlot, runLinkCheckNudges } from "@/lib/growth/link-check-nudges";
import { LEAD_GONE_QUIET_KIND } from "@/lib/leads/gone-quiet-task";
import { findLeadFollowUpTenants, runLeadFollowUpsForTenant } from "@/lib/leads/lead-nudges";
import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import {
  isWithinProactiveSendHours,
  reserveProviderProactiveSms,
} from "@/lib/delivery/proactive-sms-budget";
import { prisma } from "@/lib/prisma";
import { sendDueRenewalTexts } from "@/lib/renewals/send-renewal-texts";
import { sendDueRouteNotices } from "@/lib/route-moves/send-route-notices";
import { closePassedTestLeadTasks } from "@/lib/inbox/close-passed-test-leads";
import { dismissStaleIgnoredCallbackTasks } from "@/lib/inbox/dismiss-stale-callback-tasks";
import {
  LEAD_ADS_DISCONNECTED_KIND,
  findPendingLeadAdsTexts,
  sendPendingLeadAdsText,
} from "@/lib/inbox/lead-ads-events";
import { QUICKBOOKS_SYNC_KIND } from "@/lib/inbox/quickbooks-events";
import {
  DIGEST_TASK_MAX_AGE_DAYS,
  DIGEST_TASK_MIN_AGE_HOURS,
  composeNeedsYouSmsDigest,
  digestDayKey,
  hasSentNeedsYouSmsDigestToday,
  recordNeedsYouSmsDigestSent,
  resolveAnonymousTaskTitle,
  summarizeNeedsYouTask,
} from "@/lib/inbox/needs-you-sms-digest";
import {
  countsForOwner,
  loadClassifiedNeedsYouTasks,
} from "@/lib/inbox/needs-you-freshness";
import { ACTIONABLE_INBOX_TASK_STATUSES } from "@/lib/inbox/task-lifecycle";
import { isNeedsYouSmsNudgesEnabled } from "@/lib/provider/provider-preferences";
import {
  confirmationWallClockDiscoveryBounds,
  queueAppointmentConfirmationsForTenant,
} from "@/lib/scheduling/appointment-confirmation";

const TASK_SCAN_LIMIT = 25;

type DurableStep = {
  // Inngest Jsonify's step results; QA/tests pass a passthrough runner.
  run: (name: string, fn: () => unknown) => unknown;
};

function typedStep(step: DurableStep) {
  return {
    run: async <T>(name: string, fn: () => T | Promise<T>): Promise<T> =>
      (await step.run(name, fn)) as T,
  };
}

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

/** Tenants with open work or a booking in the T-24h confirmation window. */
export async function findSweepTenantIds(now: Date = new Date()): Promise<string[]> {
  const tenants = await prisma.inboxTask.findMany({
    where: { status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] } },
    select: { tenantId: true },
    distinct: ["tenantId"],
  });
  const commitmentTenants = await prisma.commitment.findMany({
    where: { status: "open", dueAt: { lt: now } },
    select: { tenantId: true },
    distinct: ["tenantId"],
  });
  // scheduled_at is wall-clock, so use the zone-agnostic wall-clock superset;
  // each tenant's own window is applied in queueAppointmentConfirmationsForTenant.
  const { start, end } = confirmationWallClockDiscoveryBounds(now);
  const bookingTenants = await prisma.$queryRaw<Array<{ tenant_id: string }>>(
    Prisma.sql`
      SELECT DISTINCT provider_profile_id AS tenant_id
      FROM public.bookings
      WHERE scheduled_at >= ${start.toISOString()}::timestamptz
        AND scheduled_at < ${end.toISOString()}::timestamptz
        AND status IN ('accepted', 'confirmed', 'in_progress', 'requested')
    `,
  );
  const leadTenants = await findLeadFollowUpTenants(now);
  return [
    ...new Set([
      ...tenants.map((t) => t.tenantId),
      ...commitmentTenants.map((t) => t.tenantId),
      ...bookingTenants.map((t) => t.tenant_id),
      ...leadTenants,
    ]),
  ];
}

/**
 * Tenants with work actually due, per chore. The sweep's cost follows this
 * work, not the number of accounts: each chore runs in batches of tenants,
 * one Inngest step per batch, so an idle account costs nothing.
 */
export type SweepWork = {
  confirmations: string[];
  leadAdsTexts: string[];
  digests: string[];
  leadFollowUps: string[];
};

export async function findSweepWork(now: Date = new Date()): Promise<SweepWork> {
  const { start, end } = confirmationWallClockDiscoveryBounds(now);
  const bookingTenants = await prisma.$queryRaw<Array<{ tenant_id: string }>>(
    Prisma.sql`
      SELECT DISTINCT provider_profile_id AS tenant_id
      FROM public.bookings
      WHERE scheduled_at >= ${start.toISOString()}::timestamptz
        AND scheduled_at < ${end.toISOString()}::timestamptz
        AND status IN ('accepted', 'confirmed', 'in_progress', 'requested')
    `,
  );
  const leadAdsTenants = await prisma.inboxTask.findMany({
    where: {
      kind: LEAD_ADS_DISCONNECTED_KIND,
      status: { in: ["open", "processing"] },
      metadata: { path: ["ownerTextSentAt"], equals: Prisma.JsonNull },
    },
    select: { tenantId: true },
    distinct: ["tenantId"],
  });
  // The digest itself checks opt-in, hours, freshness and once-a-day; this
  // only finds accounts that have something it could be about.
  const taskTenants = await prisma.inboxTask.findMany({
    where: { status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] } },
    select: { tenantId: true },
    distinct: ["tenantId"],
  });
  const commitmentTenants = await prisma.commitment.findMany({
    where: { status: "open", dueAt: { lt: now } },
    select: { tenantId: true },
    distinct: ["tenantId"],
  });
  return {
    confirmations: unique(bookingTenants.map((t) => t.tenant_id)),
    leadAdsTexts: unique(leadAdsTenants.map((t) => t.tenantId)),
    digests: unique([
      ...taskTenants.map((t) => t.tenantId),
      ...commitmentTenants.map((t) => t.tenantId),
    ]),
    leadFollowUps: unique(await findLeadFollowUpTenants(now)),
  };
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}

/** Tenants per Inngest step. Each chore's own keys keep a retried batch from sending twice. */
export const SWEEP_BATCH_SIZE = 25;

function batches<T>(items: T[], size: number = SWEEP_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Run `fn` for every tenant, one step per batch, and add up its counts. A
 * tenant that fails is logged and skipped; it is picked up again on the next
 * hourly run, since every chore here works from what is still due.
 */
async function forEachTenantInBatches<K extends string>(
  step: ReturnType<typeof typedStep>,
  chore: string,
  tenantIds: string[],
  fn: (tenantId: string) => Promise<Record<K, number>>,
  keys: readonly K[],
): Promise<Record<K, number>> {
  const zero = () => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  const total = zero();
  const groups = batches(tenantIds);
  for (let i = 0; i < groups.length; i += 1) {
    const counts = await step.run(`${chore}-batch-${i}`, async () => {
      const sum = zero();
      for (const tenantId of groups[i]!) {
        try {
          const result = await fn(tenantId);
          for (const k of keys) sum[k] += result[k];
        } catch (err) {
          logger.error("sweep_open_loops.tenant_failed", {
            chore,
            tenantId,
            err: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return sum;
    });
    for (const k of keys) total[k] += counts[k];
  }
  return total;
}

const COUNT = ["count"] as const;
const count = (n: number) => ({ count: n });

async function sendPendingLeadAdsTextsForTenant(tenantId: string): Promise<number> {
  let sentCount = 0;
  for (const taskId of await findPendingLeadAdsTexts(tenantId)) {
    if (await sendPendingLeadAdsText(tenantId, taskId)) sentCount += 1;
  }
  return sentCount;
}

/**
 * The once-a-day Needs You text for one opted-in owner: open tasks from the
 * last 7 days plus overdue promises. Returns 1 when it went out.
 */
export async function sendNeedsYouDigestForTenant(
  tenantId: string,
  now: Date,
): Promise<number> {
  if (!(await isWithinProactiveSendHours(tenantId))) return 0;

  const prefs = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { channelPolicy: true },
  });
  if (!isNeedsYouSmsNudgesEnabled(prefs?.channelPolicy)) return 0;

  // Actionable only. awaiting_outcome is not a provider nudge.
  const digestTasks = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] },
      // A quoted lead that went quiet is the owner's call
      // when they next look, not a reason to text them. QuickBooks sync
      // items are never texted either.
      kind: { notIn: [LEAD_GONE_QUIET_KIND, QUICKBOOKS_SYNC_KIND] },
      createdAt: {
        gte: daysAgo(DIGEST_TASK_MAX_AGE_DAYS),
        lt: hoursAgo(DIGEST_TASK_MIN_AGE_HOURS),
      },
    },
    orderBy: { createdAt: "asc" },
    take: TASK_SCAN_LIMIT,
    select: {
      id: true,
      title: true,
      subjectActorId: true,
      referencedConversationId: true,
      metadata: true,
    },
  });

  const overdue = await prisma.commitment.findMany({
    where: {
      tenantId,
      status: "open",
      dueAt: { lt: new Date() },
    },
    orderBy: { dueAt: "asc" },
    take: TASK_SCAN_LIMIT,
    select: {
      id: true,
      content: true,
      conversationId: true,
    },
  });

  // Stale items and test leads never reach the owner's text (task-freshness.ts),
  // and neither do overdue promises on their threads (e.g. "text Walter to
  // confirm the requested time" on a test lead).
  const classified = await loadClassifiedNeedsYouTasks(tenantId, now);
  const notCounted = new Set(
    classified.filter((task) => !countsForOwner(task)).map((task) => task.id),
  );
  const countedThreads = new Set(
    classified.filter(countsForOwner).map((task) => task.referencedConversationId),
  );
  const notCountedThreads = new Set(
    classified
      .filter((task) => !countsForOwner(task))
      .map((task) => task.referencedConversationId)
      .filter((id) => !countedThreads.has(id)),
  );
  const overdueCounted = overdue.filter(
    (c) => !c.conversationId || !notCountedThreads.has(c.conversationId),
  );

  const summarized = [];
  for (const task of digestTasks.filter((t) => !notCounted.has(t.id))) {
    const title = await resolveAnonymousTaskTitle(tenantId, task);
    summarized.push(summarizeNeedsYouTask({ title, metadata: task.metadata }));
  }

  const message = composeNeedsYouSmsDigest({
    tasks: summarized,
    commitments: overdueCounted.map((c) => ({ content: c.content })),
  });
  if (!message) return 0;

  const dayKey = await digestDayKey(tenantId);
  if (await hasSentNeedsYouSmsDigestToday(tenantId, dayKey)) return 0;

  const budgetOk = await reserveProviderProactiveSms(tenantId);
  if (!budgetOk) return 0;

  const reserved = await recordNeedsYouSmsDigestSent({
    tenantId,
    dayKey,
    body: message,
  });
  if (!reserved) {
    logger.error("sweep_open_loops.digest_reserve_failed", { tenantId });
    return 0;
  }

  const sourceConversationId =
    digestTasks[0]?.referencedConversationId ??
    overdueCounted[0]?.conversationId ??
    undefined;
  const result = await notifyProvider({
    tenantId,
    message,
    sourceConversationId,
  });
  return result.ok ? 1 : 0;
}

/**
 * Production sweep body. Tests and QA pass `now` so reminder discovery does
 * not depend on Postgres NOW() or Inngest's private .fn field.
 */
export async function runSweepOpenLoops(opts?: {
  now?: Date;
  step?: DurableStep;
}): Promise<{
  tenants: number;
  nudgesSent: number;
  confirmationsQueued: number;
  linkCheckNudges: number;
  renewalTexts: number;
  routeNotices: number;
  leadNudges: number;
  leadsGoneQuiet: number;
}> {
  const now = opts?.now ?? new Date();
  const step = typedStep(
    opts?.step ?? {
      run: async (_name: string, fn: () => unknown) => fn(),
    },
  );

  // Decided in the first attempt and memoized, so a replay that runs past
  // 18:30 UTC still does the day's link check pass.
  const linkCheckSlot = await step.run("link-check-slot", async () => isLinkCheckSlot(now));

  const work = await step.run("find-due", async () => findSweepWork(now));

  const confirmationsQueued = (
    await forEachTenantInBatches(
      step,
      "confirmations",
      work.confirmations,
      async (tenantId) => count(await queueAppointmentConfirmationsForTenant(tenantId, now)),
      COUNT,
    )
  ).count;

  // Meta lead ads: a "leads stopped" text that arrived at night goes out
  // once the owner's daytime hours start (src/lib/inbox/lead-ads-events.ts).
  const leadAdsTexts = (
    await forEachTenantInBatches(
      step,
      "lead-ads-texts",
      work.leadAdsTexts,
      async (tenantId) => count(await sendPendingLeadAdsTextsForTenant(tenantId)),
      COUNT,
    )
  ).count;

  const nudgesSent = (
    await forEachTenantInBatches(
      step,
      "digests",
      work.digests,
      async (tenantId) => count(await sendNeedsYouDigestForTenant(tenantId, now)),
      COUNT,
    )
  ).count;

  const leads = await forEachTenantInBatches(
    step,
    "lead-follow-ups",
    work.leadFollowUps,
    async (tenantId) => {
      const result = await runLeadFollowUpsForTenant(tenantId, now);
      return { nudged: result.nudged, askedOwner: result.askedOwner };
    },
    ["nudged", "askedOwner"] as const,
  );
  const leadNudges = leads.nudged;
  const leadsGoneQuiet = leads.askedOwner;

  const linkCheckNudges = linkCheckSlot
    ? (await step.run("link-check-nudges", async () => runLinkCheckNudges(now))).sent
    : 0;

  const renewals = await sendDueRenewalTexts({ now, step });
  const renewalTexts = renewals.asks + renewals.reminders;
  const routeNotices = (await sendDueRouteNotices({ now, step })).sent;

  const tenants = unique([
    ...work.confirmations,
    ...work.leadAdsTexts,
    ...work.digests,
    ...work.leadFollowUps,
  ]).length;

  logger.info("sweep_open_loops.complete", {
    tenants,
    nudgesSent,
    confirmationsQueued,
    linkCheckNudges,
    renewalTexts,
    routeNotices,
    leadNudges,
    leadsGoneQuiet,
    leadAdsTexts,
  });

  return {
    tenants,
    nudgesSent,
    confirmationsQueued,
    linkCheckNudges,
    renewalTexts,
    routeNotices,
    leadNudges,
    leadsGoneQuiet,
  };
}

/** Hourly at :05, off the busy top of the hour. */
export const sweepOpenLoops = inngest.createFunction(
  { id: "sweep-open-loops", retries: 1 },
  { cron: "5 * * * *" },
  async ({ step }) => runSweepOpenLoops({ step }),
);

/**
 * Once a day: close callback requests nobody answered in 14 days and test
 * leads whose requested time passed. No texts either way, so one step per
 * chore covers every account.
 */
export async function runDailyCleanup(opts?: {
  now?: Date;
  step?: DurableStep;
}): Promise<{ tenants: number; staleDismissed: number; testLeadsClosed: number }> {
  const now = opts?.now ?? new Date();
  const step = typedStep(
    opts?.step ?? {
      run: async (_name: string, fn: () => unknown) => fn(),
    },
  );
  const tenantIds = await step.run("find-tenants", async () => {
    const rows = await prisma.inboxTask.findMany({
      where: { status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] } },
      select: { tenantId: true },
      distinct: ["tenantId"],
    });
    return unique(rows.map((r) => r.tenantId));
  });
  const staleDismissed = await step.run("dismiss-stale-callbacks", async () => {
    let sum = 0;
    for (const tenantId of tenantIds) sum += await dismissStaleIgnoredCallbackTasks(tenantId);
    return sum;
  });
  const testLeadsClosed = await step.run("close-passed-test-leads", async () => {
    let sum = 0;
    for (const tenantId of tenantIds) sum += await closePassedTestLeadTasks(tenantId, now);
    return sum;
  });
  logger.info("sweep_daily_cleanup.complete", {
    tenants: tenantIds.length,
    staleDismissed,
    testLeadsClosed,
  });
  return { tenants: tenantIds.length, staleDismissed, testLeadsClosed };
}

/** 09:10 UTC daily; no texts, so the hour doesn't matter to owners. */
export const sweepDailyCleanup = inngest.createFunction(
  { id: "sweep-daily-cleanup", retries: 1 },
  { cron: "10 9 * * *" },
  async ({ step }) => runDailyCleanup({ step }),
);
