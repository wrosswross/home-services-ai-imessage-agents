// One daily Needs You SMS digest (opt-in). Replaces per-task sweeper texts.

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

/** Placeholder used by inbox task titles when the homeowner had no name yet. */
export const ANONYMOUS_CUSTOMER = "A homeowner";

export const NEEDS_YOU_SMS_DIGEST_META_KIND = "needs_you_sms_digest";

/** SMS digest only includes tasks newer than this. Older items stay in Inbox. */
export const DIGEST_TASK_MAX_AGE_DAYS = 7;

/** Do not re-text a brand-new first ping in the same morning. */
export const DIGEST_TASK_MIN_AGE_HOURS = 4;

const MAX_DIGEST_LINES = 4;

export type DigestTaskInput = {
  title: string;
  metadata?: unknown;
};

export type DigestItem = {
  summary: string;
  customerFirstName: string | null;
  verb: string;
};

export function dayKeyInTimezone(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function firstNameFromDisplayName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

function extractNameFromTitle(title: string): string | null {
  const fromMatch = title.match(/\bfrom\s+(.+)$/i);
  if (fromMatch?.[1]) return fromMatch[1].trim();
  const forMatch = title.match(/\bfor\s+(.+)$/i);
  if (forMatch?.[1]) return forMatch[1].trim();
  const sendMatch = title.match(/^Send\s+(.+)\s+a quote/i);
  if (sendMatch?.[1]) return sendMatch[1].trim();
  return null;
}

/**
 * Turn a frozen inbox title plus storefront metadata into a short digest line.
 * Prefer service + first name over "New quote request from Avery Hollis (test)".
 */
export function summarizeNeedsYouTask(input: DigestTaskInput): DigestItem {
  const meta =
    input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
      ? (input.metadata as Record<string, unknown>)
      : {};
  const customerName =
    (typeof meta.customerName === "string" && meta.customerName.trim()) ||
    extractNameFromTitle(input.title);
  const service =
    typeof meta.serviceName === "string" && meta.serviceName.trim()
      ? meta.serviceName.trim()
      : null;
  if (customerName === ANONYMOUS_CUSTOMER) {
    return {
      summary: input.title,
      customerFirstName: null,
      verb: /quote/i.test(input.title) ? "quote" : "reply",
    };
  }
  const first = customerName ? firstNameFromDisplayName(customerName) : null;
  const quoteRequested =
    meta.quoteRequested === true || /quote/i.test(input.title);
  const isBooking = /booking/i.test(input.title);
  const isInvoice = /invoice/i.test(input.title);
  const isMessage = /message/i.test(input.title);

  if (service && first && quoteRequested) {
    return {
      summary: `${service} quote for ${first}`,
      customerFirstName: first,
      verb: "quote",
    };
  }
  if (service && first && isBooking) {
    return {
      summary: `${service} booking for ${first}`,
      customerFirstName: first,
      verb: "confirm",
    };
  }
  if (isInvoice && first) {
    return {
      summary: `invoice for ${first}`,
      customerFirstName: first,
      verb: "review",
    };
  }
  if (quoteRequested && first) {
    return {
      summary: `quote for ${first}`,
      customerFirstName: first,
      verb: "quote",
    };
  }
  if (isBooking && first) {
    return {
      summary: `booking from ${first}`,
      customerFirstName: first,
      verb: "confirm",
    };
  }
  if (isMessage && first) {
    return {
      summary: `message from ${first}`,
      customerFirstName: first,
      verb: "reply",
    };
  }

  return {
    summary: input.title,
    customerFirstName: first,
    verb: "reply",
  };
}

export function composeNeedsYouSmsDigest(input: {
  tasks: DigestItem[];
  commitments: Array<{ content: string }>;
}): string | null {
  const items = [
    ...input.tasks.map((t) => t.summary),
    ...input.commitments.map((c) => c.content.trim()).filter(Boolean),
  ];
  if (items.length === 0) return null;

  const shown = items.slice(0, MAX_DIGEST_LINES);
  const numbered = shown
    .map((line, index) => `${index + 1}. ${line}`)
    .join("\n");
  const first = input.tasks[0];
  const example =
    first?.customerFirstName && first.verb !== "reply"
      ? `reply here via text message (${first.verb} ${first.customerFirstName})`
      : "reply here via text message with what you want Village to do";

  return [
    `Waiting on you (${items.length}):`,
    numbered,
    `To clear these, ${example} or tap the bell in the Village app, then Needs You.`,
  ].join("\n");
}

/**
 * Task titles freeze "A homeowner" at create time. Re-resolve once we know
 * the name so the digest is not anonymous.
 */
export async function resolveAnonymousTaskTitle(
  tenantId: string,
  task: { title: string; subjectActorId: string | null },
): Promise<string> {
  if (!task.subjectActorId || !task.title.includes(ANONYMOUS_CUSTOMER)) {
    return task.title;
  }

  const actor = await prisma.actor.findFirst({
    where: { id: task.subjectActorId },
    select: { firstName: true, lastName: true },
  });
  const name = [actor?.firstName, actor?.lastName].filter(Boolean).join(" ").trim();
  if (!name) return task.title;

  logger.info("needs_you_sms_digest.title_resolved", { tenantId, name });
  return task.title.replace(ANONYMOUS_CUSTOMER, name);
}

export async function hasSentNeedsYouSmsDigestToday(
  tenantId: string,
  dayKey: string,
  now: Date = new Date(),
): Promise<boolean> {
  const since = new Date(now.getTime() - 36 * 60 * 60 * 1000);
  const events = await prisma.conversationEvent.findMany({
    where: {
      tenantId,
      kind: "status_change",
      createdAt: { gte: since },
    },
    select: { metadata: true },
    take: 50,
  });
  return events.some((event) => {
    const meta = (event.metadata ?? {}) as Record<string, unknown>;
    return meta.kind === NEEDS_YOU_SMS_DIGEST_META_KIND && meta.dayKey === dayKey;
  });
}

export async function recordNeedsYouSmsDigestSent(opts: {
  tenantId: string;
  dayKey: string;
  body: string;
  now?: Date;
}): Promise<boolean> {
  const now = opts.now ?? new Date();
  const providerConv = await prisma.conversation.findFirst({
    where: { tenantId: opts.tenantId, mode: "provider_dm", active: true },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true },
  });
  if (!providerConv) {
    logger.warn("needs_you_sms_digest.no_provider_dm", { tenantId: opts.tenantId });
    return false;
  }

  try {
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId: providerConv.id,
        kind: "status_change",
        summary: "Needs You SMS digest sent",
        metadata: {
          kind: NEEDS_YOU_SMS_DIGEST_META_KIND,
          dayKey: opts.dayKey,
          body: opts.body,
          reservedAt: now.toISOString(),
        },
      },
    });
    return true;
  } catch (err) {
    logger.error("needs_you_sms_digest.record_failed", {
      tenantId: opts.tenantId,
      err: String(err),
    });
    return false;
  }
}

export async function digestDayKey(tenantId: string, now: Date = new Date()): Promise<string> {
  const timezone = await getProviderTimezone(tenantId, null);
  return dayKeyInTimezone(now, timezone);
}
