// Morning briefing for the Inbox Needs You tab; reuses daily digest builders
// for today's jobs plus cheap open-task / unread-thread counts.

import {
  isUnreadConversation,
  providerLastReadAt,
} from "@/lib/inbox/format-thread-preview";
import { loadReferencedThread } from "@/lib/inbox/needs-you";
import {
  countsForOwner,
  loadClassifiedNeedsYouTasks,
  type ClassifiedNeedsYouTask,
} from "@/lib/inbox/needs-you-freshness";
import { STALE_AFTER_DAYS } from "@/lib/inbox/task-freshness";
import type { InboxBriefingResponse } from "@/lib/inbox/types";
import { getDailyDigestData } from "@/lib/provider/digest-data";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { formatBookingWallClock } from "@/lib/scheduling/timezone";
import type { ConversationMode } from "@prisma/client";

const CUSTOMER_MODES: ConversationMode[] = ["homeowner_dm", "customer_group"];
const JOB_SNIPPET_LIMIT = 3;

function formatJobTime(scheduledAt: Date): string {
  return formatBookingWallClock(scheduledAt);
}

function buildSuggestedPrompt(input: {
  jobsCount: number;
  upcomingJobsCount: number;
  needsYouCount: number;
  unreadCount: number;
  jobLines: string[];
}): string {
  const scheduleEmpty = input.jobsCount === 0 && input.upcomingJobsCount === 0;
  const parts: string[] = [];

  if (scheduleEmpty) {
    parts.push(
      "My calendar is empty today and I have nothing booked for the next week.",
    );
    parts.push(
      "Help me fill it — ideas for Nextdoor posts, door-knocking nearby, and short texts to past customers.",
    );
    parts.push("What should I do first to get more jobs?");
  } else {
    parts.push("Give me a quick rundown of today.");
    if (input.jobsCount > 0) {
      parts.push(
        `I have ${input.jobsCount} job${input.jobsCount === 1 ? "" : "s"} on the calendar` +
          (input.jobLines.length > 0 ? `: ${input.jobLines.join("; ")}` : "."),
      );
    } else {
      parts.push("No jobs scheduled today.");
    }
    if (input.needsYouCount > 0) {
      parts.push(
        `${input.needsYouCount} Needs You item${input.needsYouCount === 1 ? "" : "s"} still open.`,
      );
    }
    if (input.unreadCount > 0) {
      parts.push(
        `${input.unreadCount} customer thread${input.unreadCount === 1 ? "" : "s"} waiting on a reply.`,
      );
    }
    parts.push("What should I focus on first?");
  }

  return parts.join(" ");
}

function isUnreadCustomerRow(row: {
  lastInboundAt: Date | null;
  lastOutboundAt: Date | null;
  participants?: Array<{ role: string; lastReadAt: Date | null }>;
}): boolean {
  return isUnreadConversation({
    lastReadAt: providerLastReadAt(row.participants ?? []),
    lastInboundAt: row.lastInboundAt,
    lastOutboundAt: row.lastOutboundAt,
  });
}

export async function countUnreadCustomerThreads(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const rows = await listUnreadCustomerThreadRows(tenantId, { now });
  return (await withoutTestLeadThreads(tenantId, rows.filter((row) => isUnreadCustomerRow(row))))
    .length;
}

/**
 * Test leads' threads never count for the owner: leave
 * out any thread a Needs You task flagged as a test lead points at.
 */
async function withoutTestLeadThreads<T extends { id: string }>(
  tenantId: string,
  rows: T[],
): Promise<T[]> {
  if (rows.length === 0) return rows;
  const testTasks = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      referencedConversationId: { in: rows.map((row) => row.id) },
      metadata: { path: ["isTest"], equals: true },
    },
    select: { referencedConversationId: true },
  });
  if (testTasks.length === 0) return rows;
  const testIds = new Set(testTasks.map((task) => task.referencedConversationId));
  return rows.filter((row) => !testIds.has(row.id));
}

export type UnreadCustomerThread = {
  conversationId: string;
  contactName: string;
  preview: string;
  channel: string;
  lastInboundAt: string;
  addressSnippet: string | null;
};

// Same 14 days as Needs You (task-freshness.ts): a customer text older than
// that is history, not something waiting on a reply. `anyAge` is for lookups
// (relay "the unread thread on Elm St"), which must still find older threads.
async function listUnreadCustomerThreadRows(
  tenantId: string,
  opts: { now?: Date; anyAge?: boolean } = {},
) {
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - STALE_AFTER_DAYS * 24 * 60 * 60 * 1000);
  return prisma.conversation.findMany({
    where: {
      tenantId,
      active: true,
      mode: { in: CUSTOMER_MODES },
      lastInboundAt: opts.anyAge ? { not: null } : { gte: cutoff },
    },
    select: {
      id: true,
      primaryChannel: true,
      lastInboundAt: true,
      lastOutboundAt: true,
      subject: true,
      participants: {
        where: { role: { in: ["homeowner", "provider"] }, removedAt: null },
        select: {
          role: true,
          lastReadAt: true,
          actor: {
            select: { firstName: true, lastName: true, email: true, phoneE164: true },
          },
        },
      },
      messages: {
        where: { direction: "inbound" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { body: true, bodyText: true },
      },
    },
    orderBy: { lastInboundAt: "desc" },
    take: 200,
  });
}

/** Unread customer threads for provider agent / digest-style answers. */
export async function listUnreadCustomerThreads(
  tenantId: string,
  limit = 10,
  now: Date = new Date(),
  opts: { anyAge?: boolean } = {},
): Promise<UnreadCustomerThread[]> {
  const rows = await listUnreadCustomerThreadRows(tenantId, { now, anyAge: opts.anyAge });
  const unread = (
    await withoutTestLeadThreads(tenantId, rows.filter((row) => isUnreadCustomerRow(row)))
  ).slice(0, limit);

  const mapped = unread.map((row) => {
    const actor = row.participants.find((p) => p.role === "homeowner")?.actor;
    const nameFromParts = [actor?.firstName, actor?.lastName]
      .filter(Boolean)
      .join(" ")
      .trim();
    const contactName =
      nameFromParts || actor?.email || actor?.phoneE164 || "Customer";
    const latest = row.messages[0];
    const raw = (latest?.bodyText ?? latest?.body ?? row.subject ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const preview =
      raw.length > 120 ? `${raw.slice(0, 117).trimEnd()}...` : raw || "(no text)";
    return {
      conversationId: row.id,
      contactName,
      preview,
      channel: row.primaryChannel,
      lastInboundAt: (row.lastInboundAt ?? new Date()).toISOString(),
      addressSnippet: null as string | null,
      phone: actor?.phoneE164 ?? null,
    };
  });

  const phones = mapped.map((t) => t.phone).filter((p): p is string => Boolean(p));
  if (phones.length > 0) {
    const addresses = await addressSnippetsForPhones(tenantId, phones);
    for (const thread of mapped) {
      if (thread.phone) {
        thread.addressSnippet = addresses.get(thread.phone) ?? null;
      }
    }
  }

  return mapped.map(({ phone: _phone, ...thread }) => thread);
}

async function addressSnippetsForPhones(
  tenantId: string,
  phones: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (phones.length === 0) return out;
  const rows = await prisma.$queryRaw<
    Array<{ phone: string | null; address_line1: string | null; city: string | null }>
  >(Prisma.sql`
    SELECT phone, address_line1, city
    FROM public.customers
    WHERE provider_profile_id = ${tenantId}::uuid
      AND phone IN (${Prisma.join(phones)})
  `);
  for (const row of rows) {
    if (!row.phone) continue;
    const snippet = [row.address_line1, row.city].filter(Boolean).join(", ");
    if (snippet) out.set(row.phone, snippet);
  }
  return out;
}

/**
 * The newest item that counts, so a chip can name it ("Follow up on Vale
 * Patel's lead from Jul 16"). Customer name from the lead, else the thread.
 */
async function buildTopNeedsYou(
  tenantId: string,
  task: ClassifiedNeedsYouTask | null,
): Promise<InboxBriefingResponse["topNeedsYou"]> {
  if (!task) return null;
  const meta =
    task.metadata && typeof task.metadata === "object" && !Array.isArray(task.metadata)
      ? (task.metadata as Record<string, unknown>)
      : {};
  let customerName =
    typeof meta.customerName === "string" && meta.customerName.trim()
      ? meta.customerName.trim()
      : null;
  if (!customerName) {
    const thread = await loadReferencedThread(
      tenantId,
      task.referencedConversationId,
      task.subjectActorId,
    ).catch(() => null);
    const name = thread?.contactDisplayName ?? null;
    customerName = name && name !== "Customer" && name !== "Crew" ? name : null;
  }
  return {
    taskId: task.id,
    kind: task.kind,
    customerName,
    createdAt: task.createdAt.toISOString(),
  };
}

export async function getInboxBriefing(
  tenantId: string,
  now: Date = new Date(),
): Promise<InboxBriefingResponse> {
  const [digest, needsYouTasks, unreadCustomerThreadCount] = await Promise.all([
    getDailyDigestData(tenantId, now),
    loadClassifiedNeedsYouTasks(tenantId, now),
    countUnreadCustomerThreads(tenantId, now),
  ]);
  const freshTasks = needsYouTasks.filter(countsForOwner);
  const openNeedsYouCount = freshTasks.length;
  const staleNeedsYouCount = needsYouTasks.length - freshTasks.length;
  const topNeedsYou = await buildTopNeedsYou(tenantId, freshTasks[0] ?? null);

  const snippet = digest.todaysJobs.slice(0, JOB_SNIPPET_LIMIT);
  const todaysJobs = snippet.map((job) => ({
    scheduledAt: job.scheduledAt.toISOString(),
    serviceName: job.serviceName,
    customerName: job.customerName,
    address: job.address,
    status: job.status,
  }));

  const jobLines = snippet.map((job) => {
    const when = formatJobTime(job.scheduledAt);
    const service = job.serviceName ?? "Job";
    return `${when} ${service} with ${job.customerName}`;
  });

  return {
    todaysJobsCount: digest.todaysJobs.length,
    todaysJobs,
    upcomingJobsCount: digest.upcomingJobsCount,
    openNeedsYouCount,
    staleNeedsYouCount,
    topNeedsYou,
    unreadCustomerThreadCount,
    suggestedPrompt: buildSuggestedPrompt({
      jobsCount: digest.todaysJobs.length,
      upcomingJobsCount: digest.upcomingJobsCount,
      needsYouCount: openNeedsYouCount,
      unreadCount: unreadCustomerThreadCount,
      jobLines,
    }),
  };
}
