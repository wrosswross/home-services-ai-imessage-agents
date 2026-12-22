// Owners Village set up for them (admin setup, a claim link) are not contacted
// until they claim the account. The only exception is a reply: when they text
// or email Village themselves, answers go out for OWNER_REPLY_WINDOW_HOURS.
// Enforced in the SMS and email send gates, so no
// cron, notification, or agent path can reach them first.
//
// Claimed means: a claim link was used, or the owner has signed in. Owners who
// signed up on their own never had a claim link and are never held back.
//
// SAFETY RULE (same as provider-data.ts): tagged-template SQL only.

import { Prisma } from "@prisma/client";

import { groupConversationSid } from "@/lib/channels/conversation-sid";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const OWNER_REPLY_WINDOW_HOURS = 24;

const UNCLAIMED_TTL_MS = 60_000;
/** Claiming can't be undone, so a claimed answer is kept longer. */
const CLAIMED_TTL_MS = 10 * 60_000;
const cache = new Map<string, { unclaimed: boolean; expiresAt: number }>();

/** Test hook. */
export function clearUnclaimedOwnerCache(): void {
  cache.clear();
}

type ClaimRow = { has_link: boolean; claimed: boolean; last_sign_in_at: Date | null };

/** True while Village set this business up and the owner has not claimed it. */
export async function isTenantUnclaimed(tenantId: string, now: number = Date.now()): Promise<boolean> {
  const hit = cache.get(tenantId);
  if (hit && hit.expiresAt > now) return hit.unclaimed;

  let unclaimed = false;
  try {
    const rows = await prisma.$queryRaw<ClaimRow[]>(Prisma.sql`
      SELECT
        EXISTS (SELECT 1 FROM public.owner_claim_tokens t
                WHERE t.provider_profile_id = ${tenantId}::uuid) AS has_link,
        EXISTS (SELECT 1 FROM public.owner_claim_tokens t
                WHERE t.provider_profile_id = ${tenantId}::uuid AND t.claimed_at IS NOT NULL) AS claimed,
        (SELECT au.last_sign_in_at FROM public.provider_profiles pp
           JOIN auth.users au ON au.id = pp.user_id
          WHERE pp.id = ${tenantId}::uuid) AS last_sign_in_at
    `);
    const row = rows[0];
    unclaimed = Boolean(row?.has_link && !row.claimed && !row.last_sign_in_at);
  } catch (err) {
    // Fail open: a broken read must not stop every owner's texts. Logged at
    // error so it gets fixed; it does not cache.
    logger.error("unclaimed_owner.lookup_failed", { tenantId, err: String(err) });
    return false;
  }
  cache.set(tenantId, {
    unclaimed,
    expiresAt: now + (unclaimed ? UNCLAIMED_TTL_MS : CLAIMED_TTL_MS),
  });
  return unclaimed;
}

async function wroteToUsRecently(actorId: string, now: number): Promise<boolean> {
  const since = new Date(now - OWNER_REPLY_WINDOW_HOURS * 60 * 60 * 1000);
  const inbound = await prisma.message.findFirst({
    where: { authorActorId: actorId, direction: "inbound", createdAt: { gte: since } },
    select: { id: true },
  });
  return inbound !== null;
}

/** True when this number is an unclaimed owner Village may not text right now. */
export async function isHeldBackOwnerPhone(
  phoneE164: string,
  now: number = Date.now(),
): Promise<boolean> {
  const actor = await prisma.actor.findUnique({
    where: { phoneE164 },
    select: { id: true, kind: true, tenantId: true },
  });
  if (!actor || actor.kind !== "provider" || !actor.tenantId) return false;
  if (!(await isTenantUnclaimed(actor.tenantId, now))) return false;
  return !(await wroteToUsRecently(actor.id, now));
}

/** True when this address is an unclaimed owner's login email and they have not written in. */
export async function isHeldBackOwnerEmail(
  email: string,
  now: number = Date.now(),
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT pp.id::text AS id
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    WHERE lower(u.email) = lower(${email.trim()})
    LIMIT 1
  `);
  const tenantId = rows[0]?.id;
  if (!tenantId || !(await isTenantUnclaimed(tenantId, now))) return false;
  const owner = await prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
    select: { id: true },
  });
  return !(owner && (await wroteToUsRecently(owner.id, now)));
}

/** True when a group text includes an owner who has not claimed yet. */
export async function groupHasUnclaimedOwner(
  groupId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const conv = await prisma.conversation.findUnique({
    where: { blooioSid: groupConversationSid(groupId.replace(/^group:/, "")) },
    select: {
      participants: {
        where: { removedAt: null },
        select: { actor: { select: { kind: true, tenantId: true } } },
      },
    },
  });
  for (const p of conv?.participants ?? []) {
    if (p.actor.kind === "provider" && p.actor.tenantId) {
      if (await isTenantUnclaimed(p.actor.tenantId, now)) return true;
    }
  }
  return false;
}
