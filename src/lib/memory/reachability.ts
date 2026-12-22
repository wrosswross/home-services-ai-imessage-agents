import { prisma } from "@/lib/prisma";
import {
  findTenantCustomerEmails,
  findTenantCustomerPhones,
} from "@/lib/provider/provider-data";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { isSmsSuppressed } from "@/lib/suppression/sms";

export type CustomerReachability = {
  canSms: boolean;
  canEmail: boolean;
  channels: ("sms" | "email")[];
  smsConversationId: string | null;
  emailConversationId: string | null;
  // The E.164 phone to text when there is no existing SMS conversation
  // (known-contact outbound). Null when SMS is unavailable. Callers that need
  // to cold-start a thread use this to know WHICH number to reach.
  smsPhoneE164: string | null;
  // Why SMS is unavailable, so callers can render distinct copy:
  //   "no_phone"   → we have no number on file for this customer
  //   "suppressed" → the customer opted out (STOP); never text them
  smsBlockedReason: "no_phone" | "suppressed" | null;
};

/**
 * Determine how Village can reach a customer for a given provider (tenant).
 *
 * KNOWN-CONTACTS POLICY (replaces the old "Village never cold-texts" rule):
 * Village is a back-office service for the provider, so it MAY initiate a text
 * to a customer the provider already has a relationship with. SMS is available
 * when EITHER:
 *   (a) an existing SMS conversation/channel with this customer exists; the
 *       preferred path, since it means there's a live thread to continue; OR
 *   (b) the customer has a phone number on file that is tied to this tenant
 *       (a booking/quote/invoice or a CRM customer row, or their linked
 *       account phone).
 * In BOTH cases the number must NOT be on the suppression (STOP) list; a
 * customer who opted out is never texted, even if a thread exists.
 *
 * Email is available when the customer has an email on the actor OR a
 * denormalized quote/invoice/CRM email tied to this tenant (same parity as
 * phones).
 *
 * This is the single source of truth for channel selection across
 * relay_to_customer, dispatch-to-customer, and dashboard sync.
 */
export async function getCustomerReachability(
  tenantId: string,
  customerActorId: string,
): Promise<CustomerReachability> {
  const actor = await prisma.actor.findUnique({
    where: { id: customerActorId },
    select: { email: true, phoneE164: true, linkedUserId: true },
  });

  // Preferred SMS path: an existing homeowner_dm SMS thread. Its presence means
  // there's a live conversation to continue rather than a cold start.
  const smsConversation = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "homeowner_dm",
      channels: { has: "sms" },
      participants: {
        some: {
          actorId: customerActorId,
          removedAt: null,
        },
      },
    },
    select: { id: true },
    orderBy: { lastInboundAt: "desc" },
  });

  const emailConversation = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "homeowner_dm",
      channels: { has: "email" },
      participants: {
        some: {
          actorId: customerActorId,
          removedAt: null,
        },
      },
    },
    select: { id: true },
    orderBy: { lastInboundAt: "desc" },
  });

  // Resolve the best phone to text: prefer the actor's own number, then any
  // number on file that we can prove is tied to this tenant.
  const candidatePhones: string[] = [];
  if (actor?.phoneE164) candidatePhones.push(actor.phoneE164);
  const tenantPhones = await findTenantCustomerPhones(tenantId, {
    linkedUserId: actor?.linkedUserId ?? null,
    email: actor?.email ?? null,
  });
  candidatePhones.push(...tenantPhones);

  let smsPhoneE164: string | null = null;
  for (const raw of candidatePhones) {
    const normalized = tryNormalizePhone(raw);
    if (normalized) {
      smsPhoneE164 = normalized;
      break;
    }
  }

  // SMS is only allowed to a known contact who has NOT opted out.
  let canSms = false;
  let smsBlockedReason: "no_phone" | "suppressed" | null = null;
  if (smsPhoneE164) {
    const suppressed = await isSmsSuppressed(smsPhoneE164);
    if (suppressed) {
      smsBlockedReason = "suppressed";
    } else {
      canSms = true;
    }
  } else {
    smsBlockedReason = "no_phone";
  }

  let canEmail = !!actor?.email;
  if (!canEmail) {
    const tenantEmails = await findTenantCustomerEmails(tenantId, {
      linkedUserId: actor?.linkedUserId ?? null,
      phone: smsPhoneE164 ?? actor?.phoneE164 ?? null,
    });
    canEmail = tenantEmails.length > 0;
  }

  const channels: ("sms" | "email")[] = [];
  if (canSms) channels.push("sms");
  if (canEmail) channels.push("email");

  return {
    canSms,
    canEmail,
    channels,
    smsConversationId: smsConversation?.id ?? null,
    emailConversationId: emailConversation?.id ?? null,
    smsPhoneE164: canSms ? smsPhoneE164 : null,
    smsBlockedReason,
  };
}
