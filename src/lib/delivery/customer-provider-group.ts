/**
 * Find-or-create a Village + provider + customer SMS group for coordination.
 *
 * Group-first topology: attributed
 * customer SMS prefers this shared room. 1:1 homeowner_dm is the documented
 * fallback when a group cannot be created (missing provider phone, dual-role
 * same number, or Blooio create failure).
 */

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { blooioCreateGroupChat } from "@/lib/channels/blooio/client";
import {
  groupConversationSid,
  isPendingCustomerGroupSid,
  pendingCustomerGroupSid,
} from "@/lib/channels/conversation-sid";
import { PENDING_GROUP_OPENER_FACT } from "@/lib/calendar/reschedule-request-context";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import {
  resolveTenantCustomerNameByPhone,
  splitCustomerDisplayName,
} from "@/lib/identity/customer-name";
import {
  groupOpenerForEvent,
  type CustomerStatusEvent,
} from "@/lib/delivery/customer-status-sms";

export type GroupFallbackReason =
  | "provider_phone_missing"
  | "dual_role_same_phone"
  | "group_create_failed";

export type CustomerSmsChatTarget = {
  /** Blooio chat id: group id, or customer phone for 1:1 fallback. */
  chatId: string;
  conversationId: string | null;
  isGroup: boolean;
  fromPhoneE164: string;
  /** Present when isGroup is false: why the shared room was not used. */
  fallbackReason?: GroupFallbackReason;
  /** True when local records exist but Blooio has not received an opener yet. */
  pendingOpener?: boolean;
  /** True when this call opened the Blooio group (its opener was the first bubble). */
  created?: boolean;
};

export async function resolveProviderPhone(tenantId: string): Promise<{
  phoneE164: string | null;
  actorId: string | null;
  businessName: string | null;
  ownerFirstName: string | null;
}> {
  const [snapshot, providerActor] = await Promise.all([
    providerData.getProviderSnapshot(tenantId),
    findTenantProviderActor(tenantId),
  ]);

  const fromSnapshot = snapshot?.ownerPhone
    ? tryNormalizePhone(snapshot.ownerPhone)
    : null;
  const fromActor = providerActor?.phoneE164
    ? tryNormalizePhone(providerActor.phoneE164)
    : null;

  return {
    phoneE164: fromSnapshot ?? fromActor,
    actorId: providerActor?.id ?? null,
    businessName: snapshot?.businessName?.trim() || null,
    ownerFirstName: snapshot?.ownerFirstName?.trim() || null,
  };
}

/** E.164 plus +1-drift spellings so Prisma can still find stored `1404…` / `404…`. */
function customerPhoneLookupVariants(phoneE164: string): {
  exact: string[];
  last10: string | null;
} {
  const digits = phoneE164.replace(/\D/g, "");
  const last10 = digits.length >= 10 ? digits.slice(-10) : null;
  const exact = new Set<string>([phoneE164]);
  if (digits) exact.add(digits);
  if (last10) exact.add(last10);
  return { exact: [...exact], last10 };
}

function phonesMatchNormalized(
  stored: string | null | undefined,
  expectedE164: string,
): boolean {
  if (!stored) return false;
  const normalized = tryNormalizePhone(stored);
  return normalized === expectedE164;
}

export async function findExistingCustomerGroup(opts: {
  tenantId: string;
  customerPhoneE164: string;
  providerPhoneE164: string;
}): Promise<{ conversationId: string; groupId: string; pendingOpener: boolean } | null> {
  const customerPhone = tryNormalizePhone(opts.customerPhoneE164);
  const providerPhone = tryNormalizePhone(opts.providerPhoneE164);
  if (!customerPhone || !providerPhone) return null;

  const pendingSid = pendingCustomerGroupSid(opts.tenantId, customerPhone);
  const { exact, last10 } = customerPhoneLookupVariants(customerPhone);
  const rows = await prisma.conversation.findMany({
    where: {
      tenantId: opts.tenantId,
      mode: "customer_group",
      active: true,
      OR: [{ blooioSid: { startsWith: "group:" } }, { blooioSid: pendingSid }],
      participants: {
        some: {
          removedAt: null,
          OR: [
            { phoneE164: { in: exact } },
            ...(last10 ? [{ phoneE164: { endsWith: last10 } }] : []),
          ],
        },
      },
    },
    select: {
      id: true,
      blooioSid: true,
      participants: {
        where: { removedAt: null },
        select: { phoneE164: true, role: true },
      },
    },
    orderBy: { updatedAt: "desc" },
    take: 24,
  });

  for (const row of rows) {
    const hasCustomer = row.participants.some((p) =>
      phonesMatchNormalized(p.phoneE164, customerPhone),
    );
    const hasProvider = row.participants.some((p) =>
      phonesMatchNormalized(p.phoneE164, providerPhone),
    );
    if (!hasCustomer || !hasProvider) continue;
    const sid = row.blooioSid;
    if (sid && isPendingCustomerGroupSid(sid)) {
      return { conversationId: row.id, groupId: "", pendingOpener: true };
    }
    if (!sid?.startsWith("group:")) continue;
    const groupId = sid.slice("group:".length);
    if (!groupId) continue;
    return { conversationId: row.id, groupId, pendingOpener: false };
  }

  return null;
}

async function ensureCustomerActor(
  tenantId: string,
  phoneE164: string,
): Promise<string> {
  const displayName = await resolveTenantCustomerNameByPhone({
    tenantId,
    phoneE164,
  });
  const customerName = splitCustomerDisplayName(displayName);
  const actor = await prisma.actor.upsert({
    where: { phoneE164 },
    update: {},
    create: {
      kind: "homeowner",
      phoneE164,
      firstName: customerName.firstName,
      lastName: customerName.lastName,
      intakeVersion: 1,
    },
    select: { id: true },
  });
  return actor.id;
}

export async function persistCustomerGroupConversation(opts: {
  tenantId: string;
  customerPhoneE164: string;
  providerPhoneE164: string;
  providerActorId: string | null;
  blooioSid: string;
  pendingOpener: boolean;
}): Promise<{ id: string }> {
  const customerActorId = await ensureCustomerActor(
    opts.tenantId,
    opts.customerPhoneE164,
  );
  let providerActorId = opts.providerActorId;
  if (!providerActorId) {
    const created = await prisma.actor.upsert({
      where: { phoneE164: opts.providerPhoneE164 },
      update: { kind: "provider", tenantId: opts.tenantId },
      create: {
        kind: "provider",
        tenantId: opts.tenantId,
        phoneE164: opts.providerPhoneE164,
        intakeVersion: 1,
      },
      select: { id: true },
    });
    providerActorId = created.id;
  }

  const conversation = await prisma.conversation.create({
    data: {
      tenantId: opts.tenantId,
      mode: "customer_group",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid: opts.blooioSid,
      // Homeowner-facing tools read this to decide whose calendar they may touch.
      linkedProviderProfileId: opts.tenantId,
      active: true,
    },
    select: { id: true },
  });

  await prisma.conversationParticipant.createMany({
    data: [
      {
        conversationId: conversation.id,
        actorId: customerActorId,
        role: "homeowner",
        phoneE164: opts.customerPhoneE164,
      },
      {
        conversationId: conversation.id,
        actorId: providerActorId,
        role: "provider",
        phoneE164: opts.providerPhoneE164,
      },
    ],
  });

  await prisma.conversationContext.create({
    data: {
      conversationId: conversation.id,
      collectedFacts: {
        __village_created_group: true,
        __group_setup_state: "done",
        ...(opts.pendingOpener ? { [PENDING_GROUP_OPENER_FACT]: true } : {}),
      },
      pendingAsks: [],
    },
  });

  return conversation;
}

/**
 * Resolve where to send a customer-coordination SMS (document card, booking
 * confirmation, schedule change, relay) for this customer.
 * Prefers an existing Village+provider+customer group; creates one when possible;
 * falls back to 1:1 customer when provider phone is missing or group create fails.
 */
export async function resolveCustomerCoordinationSmsTarget(opts: {
  tenantId: string;
  customerPhoneE164: string;
  /** @deprecated Prefer eventKind. Still mapped to receipt when omitted. */
  isReceipt?: boolean;
  /** Selects group-opener wording. Defaults to status (plain intro) when omitted. */
  eventKind?: CustomerStatusEvent;
  /** Preview only: never create a Blooio group just because a sheet opened. */
  dryRun?: boolean;
  /** First bubble for a newly created group instead of the Village intro. */
  opener?: string;
}): Promise<CustomerSmsChatTarget | null> {
  const customerPhone = tryNormalizePhone(opts.customerPhoneE164);
  if (!customerPhone) return null;

  const fromPhoneE164 = await getSmsSenderAddress(opts.tenantId);
  if (!fromPhoneE164) return null;

  const provider = await resolveProviderPhone(opts.tenantId);
  const providerPhone = provider.phoneE164;

  // No provider phone: group create cannot proceed. 1:1 fallback remains for
  // repair / transactional paths, but this is a hard provisioning gap under
  // group-first so log at error, not warn.
  if (!providerPhone) {
    logger.error("customer_provider_group.provider_phone_missing", {
      tenantId: opts.tenantId,
      reason: "resolveProviderPhone returned null; cannot create customer_group",
    });
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "provider_phone_missing",
    };
  }

  // Dual-role (customer phone === provider phone): cannot open a Blooio group
  // with one number twice. Fall back to 1:1. Same-number is NOT a suppression
  // signal (providers who book themselves as a customer still get notices).
  if (providerPhone === customerPhone) {
    logger.warn("customer_provider_group.dual_role_fallback", {
      tenantId: opts.tenantId,
      reason: "customer phone equals provider phone",
    });
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "dual_role_same_phone",
    };
  }

  const existing = await findExistingCustomerGroup({
    tenantId: opts.tenantId,
    customerPhoneE164: customerPhone,
    providerPhoneE164: providerPhone,
  });

  if (existing) {
    return {
      chatId: existing.groupId || customerPhone,
      conversationId: existing.conversationId,
      isGroup: true,
      fromPhoneE164,
      pendingOpener: existing.pendingOpener,
    };
  }

  if (opts.dryRun) {
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
    };
  }

  const businessName = provider.businessName || "your provider";
  const eventKind: CustomerStatusEvent =
    opts.eventKind ?? (opts.isReceipt ? "receipt" : "status");
  const opener =
    opts.opener?.trim() ||
    groupOpenerForEvent(eventKind, businessName, provider.ownerFirstName);

  const createResult = await blooioCreateGroupChat({
    fromPhoneE164,
    recipientPhonesE164: [customerPhone, providerPhone],
    body: opener,
    idempotencyKey: `group-create:${opts.tenantId}:${customerPhone}:${providerPhone}`,
  });

  if (createResult.status !== "accepted" || !createResult.groupId) {
    logger.warn("customer_provider_group.create_failed", {
      tenantId: opts.tenantId,
      error: createResult.error ?? "no_group_id",
    });
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "group_create_failed",
    };
  }

  const groupId = createResult.groupId;
  const blooioSid = groupConversationSid(groupId);

  try {
    const conversation = await persistCustomerGroupConversation({
      tenantId: opts.tenantId,
      customerPhoneE164: customerPhone,
      providerPhoneE164: providerPhone,
      providerActorId: provider.actorId,
      blooioSid,
      pendingOpener: false,
    });

    return {
      chatId: groupId,
      conversationId: conversation.id,
      isGroup: true,
      fromPhoneE164,
      created: true,
    };
  } catch (err) {
    logger.warn("customer_provider_group.persist_failed", {
      tenantId: opts.tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
    // Group exists on Blooio even if DB persist failed; still send there.
    return {
      chatId: groupId,
      conversationId: null,
      isGroup: true,
      fromPhoneE164,
      created: true,
    };
  }
}

/** Best-effort text send to a resolved customer-coordination SMS target. */
export async function sendTextToCustomerTarget(
  target: CustomerSmsChatTarget,
  body: string,
  opts?: { idempotencyKey?: string },
): Promise<{ ok: boolean; messageSid: string; error?: string }> {
  // Goes through blooioAdapter so suppression (phone + derived group
  // silence) applies. Do not call the Blooio client directly here.
  const result = await blooioAdapter.send({
    fromPhoneE164: target.fromPhoneE164,
    toPhoneE164: target.chatId,
    body,
    idempotencyKey: opts?.idempotencyKey,
  });
  return {
    ok: result.status === "accepted",
    messageSid: result.messageSid,
    error: result.error,
  };
}
