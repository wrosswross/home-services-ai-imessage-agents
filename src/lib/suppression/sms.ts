// SMS opt-out / opt-in (TCPA STOP handling) for the shared Blooio number.
//
// ─── Design decision: SMS suppression is GLOBAL, not per-tenant ────────────────
// Village sends outbound SMS from a single shared Blooio number across ALL
// tenants. A customer who texts "STOP" is replying to that one number and has
// no way to distinguish which tenant is messaging them. Therefore an SMS
// opt-out must silence Village for that phone number everywhere.
//
// We implement that with option (b) from the task brief:
//   • WRITE: a single suppression row under the Village house tenant
//              (VILLAGE_HOUSE_TENANT_ID). The unique key is
//              (tenantId, channel, address), so one house-tenant row per phone.
//   • QUERY: suppression *checks* for SMS ignore tenantId entirely and match
//              on channel + address + allowedAt IS NULL. This means any legacy
//              per-tenant SMS rows also count, and the single house row covers
//              every tenant.
//
// Email suppression is unchanged: it stays tenant-scoped (bounce/complaint/
// unsubscribe are per-tenant inbox events), so this module only touches SMS.
//
// Group silence is DERIVED (never stored): customer actors in the group whose
// phones are suppressed → Village stops sending to that chatId. Provider STOP
// never cascades because only homeowner actors count. See
// docs/customer-communication-model.md §4.
//
// Outbound enforcement lives in blooioAdapter.send / sendMedia /
// sendAttachments. Callers must not re-check before send (reachability /
// resolver / inbox UX may still call isSmsSuppressed for routing display).

import { prisma } from "@/lib/prisma";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { groupConversationSid } from "@/lib/channels/conversation-sid";
import { isNonRoutableNanpPhone } from "@/lib/identity/normalize";
import type { ActorKind } from "@prisma/client";
import { groupHasUnclaimedOwner, isHeldBackOwnerPhone } from "@/lib/identity/unclaimed-owner";

// ─── Keyword detection ─────────────────────────────────────────────────────────

// Carrier-standard opt-out only. CANCEL / END / QUIT collide with ordinary
// confirmation replies ("Cancel."). STOPALL is not required by any in-repo
// carrier guidance, so it is omitted.
const OPT_OUT_KEYWORDS = new Set(["STOP", "UNSUBSCRIBE"]);

// Opt-in keywords. START and UNSTOP are unambiguous opt-in commands. YES is
// only treated as opt-in when the sender is currently suppressed (see the
// pipeline): on its own "yes" is a normal conversational reply.
const OPT_IN_KEYWORDS = new Set(["START", "UNSTOP", "YES"]);

// Normalise a body to a single candidate keyword: trim, drop trailing
// whitespace/punctuation, uppercase. Keywords only match when they are the
// ENTIRE trimmed message (optionally with trailing punctuation); so
// "cancel my appointment" does NOT opt the sender out, and "Cancel." does not
// either (CANCEL is no longer an opt-out keyword).
function normalizeKeyword(body: string): string {
  return body
    .trim()
    .replace(/[\s.!?,;:]+$/u, "") // strip trailing punctuation/whitespace
    .toUpperCase();
}

/** Returns the matched opt-out keyword (e.g. "STOP") or null if none. */
export function matchOptOutKeyword(body: string): string | null {
  const candidate = normalizeKeyword(body);
  return OPT_OUT_KEYWORDS.has(candidate) ? candidate : null;
}

/** Returns the matched opt-in keyword (e.g. "START") or null if none. */
export function matchOptInKeyword(body: string): string | null {
  const candidate = normalizeKeyword(body);
  return OPT_IN_KEYWORDS.has(candidate) ? candidate : null;
}

// ─── Suppression state (GLOBAL for SMS; see file header) ──────────────────────

/**
 * True when this phone number is currently suppressed for SMS.
 *
 * Used by the Blooio adapter (1:1 sends), reachability, the inbound resolver,
 * and inbox silenced-state UX. Group sends use {@link isGroupSmsSilenced}.
 *
 * Ignores tenantId on purpose: SMS suppression is global.
 */
export async function isSmsSuppressed(phoneE164: string): Promise<boolean> {
  const row = await prisma.suppression.findFirst({
    where: { channel: "sms", address: phoneE164, allowedAt: null },
    select: { id: true },
  });
  return row !== null;
}

/** Batch SMS suppression lookup for inbox list rows. */
export async function findSuppressedSmsAddresses(
  phones: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(phones.filter((phone) => phone.length > 0))];
  if (unique.length === 0) return new Set();
  const rows = await prisma.suppression.findMany({
    where: { channel: "sms", address: { in: unique }, allowedAt: null },
    select: { address: true },
  });
  return new Set(rows.map((row) => row.address));
}

/**
 * Record an SMS opt-out for this phone number by upserting the single
 * house-tenant suppression row. Resetting allowedAt to null re-suppresses a
 * number that had previously opted back in.
 */
export async function suppressSms(phoneE164: string): Promise<void> {
  await prisma.suppression.upsert({
    where: {
      tenantId_channel_address: {
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        channel: "sms",
        address: phoneE164,
      },
    },
    create: {
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      channel: "sms",
      address: phoneE164,
      reason: "unsubscribed",
    },
    update: { reason: "unsubscribed", allowedAt: null },
  });
  // Derived group silence is cached briefly; clear so STOP takes effect now.
  clearGroupSilenceCache();
}

/**
 * Record an SMS opt-in for this phone number by stamping allowedAt on every
 * active SMS suppression row for the address (ignoring tenantId, to also clear
 * any legacy per-tenant rows). Returns the number of rows re-enabled.
 *
 * No fan-out job: group silence is derived, so START restores groups by
 * construction once the suppression row is cleared.
 */
export async function allowSms(phoneE164: string): Promise<number> {
  const result = await prisma.suppression.updateMany({
    where: { channel: "sms", address: phoneE164, allowedAt: null },
    data: { allowedAt: new Date() },
  });
  clearGroupSilenceCache();
  return result.count;
}

// ─── Actor-kind lookup (NOT the resolver) ──────────────────────────────────────

/**
 * Indexed lookup of actor kind by phone. Returns null when no actor exists
 * (treated as unknown / customer-like for opt-out scoping).
 *
 * This must not grow into resolveContext; kind only.
 */
export async function lookupActorKindByPhone(
  phoneE164: string,
): Promise<ActorKind | null> {
  const actor = await prisma.actor.findFirst({
    where: { phoneE164 },
    select: { kind: true },
  });
  return actor?.kind ?? null;
}

/** Customer-like for opt-out scoping: homeowner or unknown (no actor row). */
export function isCustomerLikeActorKind(kind: ActorKind | null): boolean {
  return kind === null || kind === "homeowner";
}

// ─── Derived group silence ─────────────────────────────────────────────────────

const GROUP_SILENCE_TTL_MS = 15_000;

type GroupSilenceCacheEntry = {
  silenced: boolean;
  expiresAt: number;
};

const groupSilenceCache = new Map<string, GroupSilenceCacheEntry>();

/** Clear the short-TTL group silence cache (also used by tests). */
export function clearGroupSilenceCache(): void {
  groupSilenceCache.clear();
}

function normalizeGroupChatId(chatId: string): string {
  return chatId.startsWith("group:") ? chatId.slice("group:".length) : chatId;
}

/**
 * True when Village must not send into this Blooio group chatId because any
 * customer (homeowner) participant is SMS-suppressed.
 *
 * Derives from ConversationParticipant; never reads a stored silenced flag.
 * Provider / crew / parent participants do not count (provider STOP must not
 * cascade across the book of business).
 */
export async function isGroupSmsSilenced(chatId: string): Promise<boolean> {
  const groupId = normalizeGroupChatId(chatId);
  const cacheKey = groupId;
  const now = Date.now();
  const cached = groupSilenceCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.silenced;
  }

  const sid = groupConversationSid(groupId);
  const conv = await prisma.conversation.findFirst({
    where: { blooioSid: sid },
    select: {
      participants: {
        where: { removedAt: null },
        select: {
          actor: {
            select: { kind: true, phoneE164: true },
          },
        },
      },
    },
  });

  // No conversation row (e.g. Blooio group persisted on the wire but not in
  // comms yet): cannot derive customer phones. Recipient *shape* fail-closed
  // lives in classifySmsRecipient; here we treat unknown groups as not silenced
  // so orphan group delivery keeps working. STOP still blocks 1:1 phone sends.
  if (!conv) {
    groupSilenceCache.set(cacheKey, {
      silenced: false,
      expiresAt: now + GROUP_SILENCE_TTL_MS,
    });
    return false;
  }

  const customerPhones = conv.participants
    .filter((p) => p.actor.kind === "homeowner")
    .map((p) => p.actor.phoneE164)
    .filter((phone): phone is string => typeof phone === "string" && phone.length > 0);

  let silenced = false;
  for (const phone of customerPhones) {
    if (isNonRoutableNanpPhone(phone) || (await isSmsSuppressed(phone))) {
      silenced = true;
      break;
    }
  }

  groupSilenceCache.set(cacheKey, {
    silenced,
    expiresAt: now + GROUP_SILENCE_TTL_MS,
  });
  return silenced;
}

/** Batch group-silence lookup. Reuses the short TTL cache per chat id. */
export async function findSilencedGroupChatIds(
  chatIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(chatIds.map(normalizeGroupChatId).filter(Boolean))];
  if (unique.length === 0) return new Set();

  const now = Date.now();
  const silenced = new Set<string>();
  const missing: string[] = [];
  for (const groupId of unique) {
    const cached = groupSilenceCache.get(groupId);
    if (cached && cached.expiresAt > now) {
      if (cached.silenced) silenced.add(groupId);
    } else {
      missing.push(groupId);
    }
  }
  if (missing.length === 0) return silenced;

  const sids = missing.map((groupId) => groupConversationSid(groupId));
  const convs = await prisma.conversation.findMany({
    where: { blooioSid: { in: sids } },
    select: {
      blooioSid: true,
      participants: {
        where: { removedAt: null },
        select: {
          actor: { select: { kind: true, phoneE164: true } },
        },
      },
    },
  });
  const convBySid = new Map(convs.map((conv) => [conv.blooioSid, conv]));
  const customerPhones: string[] = [];
  for (const conv of convs) {
    for (const participant of conv.participants) {
      if (participant.actor.kind !== "homeowner") continue;
      const phone = participant.actor.phoneE164;
      if (phone) customerPhones.push(phone);
    }
  }
  const suppressed = await findSuppressedSmsAddresses(customerPhones);

  for (const groupId of missing) {
    const conv = convBySid.get(groupConversationSid(groupId));
    let isSilenced = false;
    if (conv) {
      const phones = conv.participants
        .filter((p) => p.actor.kind === "homeowner")
        .map((p) => p.actor.phoneE164)
        .filter((phone): phone is string => typeof phone === "string" && phone.length > 0);
      isSilenced = phones.some(
        (phone) => isNonRoutableNanpPhone(phone) || suppressed.has(phone),
      );
    }
    groupSilenceCache.set(groupId, {
      silenced: isSilenced,
      expiresAt: now + GROUP_SILENCE_TTL_MS,
    });
    if (isSilenced) silenced.add(groupId);
  }

  return silenced;
}

// ─── Adapter recipient gate ────────────────────────────────────────────────────

/** E.164 phone (ITU-T E.164 practical bounds). */
const E164_RE = /^\+[1-9]\d{6,14}$/;

export type SmsRecipientShape = "phone" | "group" | "unknown";

/**
 * Classify a Blooio chat recipient. Phone = 1:1 E.164. Group = non-E.164
 * Blooio group id (optionally with a `group:` prefix). Anything else fails closed.
 */
export function classifySmsRecipient(recipient: string): SmsRecipientShape {
  const trimmed = recipient.trim();
  if (!trimmed) return "unknown";
  if (E164_RE.test(trimmed)) return "phone";
  if (trimmed.includes(",")) return "unknown";
  if (trimmed.includes("@")) return "unknown";
  // Blooio group ids are opaque non-E.164 strings; also accept group: sid form.
  if (trimmed.startsWith("group:") || /^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return "group";
  }
  return "unknown";
}

export type SmsSendGateResult =
  | { allowed: true }
  | { allowed: false; reason: string };

/**
 * Adapter-level send gate. Call before hitting the Blooio wire.
 * Pass `bypassSuppression: true` ONLY for TCPA opt-out / opt-in confirmations.
 */
export async function gateOutboundSmsSend(opts: {
  recipient: string;
  bypassSuppression?: boolean;
  /**
   * Skip only the unclaimed-owner hold (opt-outs still apply). For an admin's
   * explicit "send anyway" to one owner; never set it from an agent path.
   */
  allowUnclaimedOwner?: boolean;
}): Promise<SmsSendGateResult> {
  if (opts.bypassSuppression) {
    return { allowed: true };
  }

  const shape = classifySmsRecipient(opts.recipient);
  if (shape === "unknown") {
    return { allowed: false, reason: "sms_suppressed: unrecognized_recipient" };
  }

  if (shape === "phone") {
    const phone = opts.recipient.trim();
    if (isNonRoutableNanpPhone(phone)) {
      return { allowed: false, reason: "sms_suppressed: non_routable_phone" };
    }
    if (await isSmsSuppressed(phone)) {
      return { allowed: false, reason: "sms_suppressed" };
    }
    // Not before they claim, except a reply to their own text.
    if (!opts.allowUnclaimedOwner && (await isHeldBackOwnerPhone(phone))) {
      return { allowed: false, reason: "sms_held: owner_not_claimed" };
    }
    return { allowed: true };
  }

  if (await isGroupSmsSilenced(opts.recipient)) {
    return { allowed: false, reason: "sms_suppressed: group_silenced" };
  }
  if (await groupHasUnclaimedOwner(opts.recipient)) {
    return { allowed: false, reason: "sms_held: owner_not_claimed" };
  }
  return { allowed: true };
}
