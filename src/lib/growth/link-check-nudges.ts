// Proactive traffic texts, run from the sweep-open-loops cron once a day.
// Village lists owners whose booking page gets no visitors; this decides when
// to text each one and what to say: ask whether the link is posted online,
// then offer to contact the founder about print with their QR code, then the Facebook
// website field and help with an existing website. The founder set the wording on
// Ask about interest, never take an order or lead with a price.
//
// Only owners who claimed their page (or signed up on their own) are texted.
// An owner Village set up is never texted first before claiming; the send gate
// enforces that too (src/lib/identity/unclaimed-owner.ts).
//
// Guardrails: Village's due list only covers pages made in the last 60 days,
// three texts at most, at least three days apart, inside the owner's 09:00 to
// 20:00 window and the provider proactive budget. A nudge is recorded before
// it is sent, so a crash never texts twice.

import { notifyProvider } from "@/lib/delivery/notify-provider";
import {
  isWithinProactiveSendHours,
  reserveProviderProactiveSms,
} from "@/lib/delivery/proactive-sms-budget";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { isVillageCallError } from "@/lib/village/booking-page-client";
import {
  fetchLinkCheck,
  fetchLinkChecksDue,
  type LinkCheck,
  type LinkCheckDue,
} from "@/lib/village/link-check-client";

const DAY_MS = 24 * 60 * 60 * 1000;

export const LINK_NUDGE_EVENT_KIND = "link_check_nudge";

/** Days since the page was made when each traffic text is due. */
export const TRAFFIC_NUDGE_DAYS = [3, 10, 24] as const;
export const LINK_NUDGE_MIN_GAP_DAYS = 3;

/** 18:00 UTC is 1pm Eastern and 10am Pacific, inside most owners' window. */
const LINK_CHECK_SLOT_UTC_HOUR = 18;

/** The sweep runs hourly at :05; the link check pass runs in the 18:05 UTC run. */
export function isLinkCheckSlot(now: Date): boolean {
  return now.getUTCHours() === LINK_CHECK_SLOT_UTC_HOUR && now.getUTCMinutes() < 30;
}

/** Index of the next traffic text, or null when none is due yet. */
export function dueNudgeStep(input: {
  daysSinceSetup: number;
  sentCount: number;
  lastSentAt: Date | null;
  now: Date;
}): number | null {
  const dueDay = TRAFFIC_NUDGE_DAYS[input.sentCount];
  if (dueDay === undefined || input.daysSinceSetup < dueDay) return null;
  if (
    input.lastSentAt &&
    input.now.getTime() - input.lastSentAt.getTime() < LINK_NUDGE_MIN_GAP_DAYS * DAY_MS
  ) {
    return null;
  }
  return input.sentCount;
}

const hi = (firstName: string) => (firstName.trim() ? `Hi ${firstName.trim()}, ` : "Hi, ");

/** The step that carries the QR image: the one that offers print with it. */
export const QR_NUDGE_STEP = 1;

export function trafficNudgeText(step: number, check: LinkCheck): string {
  const page = check.bookingPage.url ?? "your booking page link";
  if (step === 0) {
    return `${hi(check.firstName)}I noticed you haven't had much customer activity through your booking link yet. Have you posted it around online so customers can find it? Facebook and Nextdoor tend to work well: ${page}`;
  }
  if (step === QR_NUDGE_STEP) {
    return `${hi(check.firstName)}here's the QR code for your booking page. If you like, I can contact Avery to see if he can make you door hangers or flyers with it on them. Would that be of interest? Just want to make sure you're getting good use out of your link.`;
  }
  return `${hi(check.firstName)}one easy way to get more people to your page: put ${page} in the Website field of your Facebook business page. Already have your own website? Send me the address and Avery can set Village up on it.`;
}

/** What the thread's activity log says each text was about. */
const NUDGE_SUMMARIES = [
  "Asked the owner whether they have posted their booking link online.",
  "Sent the QR code and offered to contact Avery about door hangers or flyers.",
  "Texted the owner about the Facebook website field and website help.",
] as const;

async function priorNudges(tenantId: string) {
  const rows = await prisma.conversationEvent.findMany({
    where: {
      tenantId,
      metadata: { path: ["kind"], equals: LINK_NUDGE_EVENT_KIND },
      AND: [{ metadata: { path: ["track"], equals: "traffic" } }],
    },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
    take: 10,
  });
  return { sentCount: rows.length, lastSentAt: rows[0]?.createdAt ?? null };
}

type NudgeOutcome = "sent" | "skipped" | "failed";

async function nudgeOne(due: LinkCheckDue, now: Date): Promise<NudgeOutcome> {
  const tenantId = due.providerProfileId;
  if (due.stage !== "needs_traffic") return "skipped";

  const prior = await priorNudges(tenantId);
  const step = dueNudgeStep({ daysSinceSetup: due.daysSinceSetup, ...prior, now });
  if (step === null) return "skipped";
  if (!(await isWithinProactiveSendHours(tenantId, now))) return "skipped";

  const owner = await findTenantProviderActor(tenantId);
  const ownerPhone = owner?.phoneE164 ? tryNormalizePhone(owner.phoneE164) : null;
  if (!owner || !ownerPhone) return "skipped";

  // Re-read: the owner may have changed since the due list, and an unclaimed
  // owner is never texted first.
  const check = await fetchLinkCheck(tenantId);
  if (isVillageCallError(check) || check.stage !== "needs_traffic") return "skipped";
  if (check.claim.state === "unclaimed") return "skipped";

  // Owners who never texted in have no thread yet, and the budget needs one.
  const conversationId = await ensureProviderThread({
    tenantId,
    providerActorId: owner.id,
    providerPhoneE164: ownerPhone,
  });
  if (!(await reserveProviderProactiveSms(tenantId, now))) return "skipped";

  await prisma.conversationEvent.create({
    data: {
      tenantId,
      conversationId,
      kind: "status_change",
      summary: NUDGE_SUMMARIES[step] ?? NUDGE_SUMMARIES[0],
      metadata: {
        kind: LINK_NUDGE_EVENT_KIND,
        track: "traffic",
        step,
        stage: due.stage,
        sentAt: now.toISOString(),
      },
    },
  });

  const mediaImageUrls =
    step === QR_NUDGE_STEP && check.bookingPage.qrImageUrl ? [check.bookingPage.qrImageUrl] : undefined;
  const result = await notifyProvider({
    tenantId,
    message: trafficNudgeText(step, check),
    mediaImageUrls,
  });
  if (!result.ok) {
    logger.warn("link_check_nudge.send_failed", { tenantId, step, reason: result.reason });
    return "failed";
  }
  return "sent";
}

/** One daily pass over Village's due list. Never throws past one owner. */
export async function runLinkCheckNudges(now: Date = new Date()): Promise<{
  due: number;
  sent: number;
  failed: number;
}> {
  const due = await fetchLinkChecksDue();
  if (isVillageCallError(due)) {
    logger.error("link_check_nudge.due_failed", { status: due.status, error: due.error });
    return { due: 0, sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;
  for (const owner of due) {
    try {
      const outcome = await nudgeOne(owner, now);
      if (outcome === "sent") sent += 1;
      if (outcome === "failed") failed += 1;
    } catch (err) {
      failed += 1;
      logger.error("link_check_nudge.owner_failed", {
        tenantId: owner.providerProfileId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  logger.info("link_check_nudge.complete", { due: due.length, sent, failed });
  return { due: due.length, sent, failed };
}
