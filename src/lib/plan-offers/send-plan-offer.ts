// Vinny's plan offer after a one-time job. Asks one
// question ("Would you like us to take care of your mowing every 2 weeks next
// season?"); the yes reply with the sign-up link comes from answer_plan_offer.
//
// Every text goes through deliverCustomerSms, so the Customer Message Gateway
// applies the owner's "Plan offers" setting (off until they turn it on), quiet
// hours, the daily cap, the content guard, consent and STOP suppression. The
// tenant is always the business that did the job, never the Village house
// tenant, even when the customer's 1:1 thread lives on the shared number.

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { resolveCustomerMessageEnabled } from "@/lib/provider/customer-communication-policy";

import { planOfferAskText } from "./plan-offer-copy";
import { requestPlanOfferAfterJob } from "./village-plan-offers";

export type PlanOfferOutcome =
  | { sent: true; messageId: string | null }
  | { sent: false; reason: string };

export function planOfferIdempotencyKey(bookingId: string): string {
  return `plan-offer:${bookingId}`;
}

export async function sendPlanOfferAfterJob(input: {
  providerProfileId: string;
  bookingId: string;
  now?: Date;
}): Promise<PlanOfferOutcome> {
  const now = input.now ?? new Date();
  if (input.providerProfileId === VILLAGE_HOUSE_TENANT_ID) return { sent: false, reason: "house_tenant" };

  // Checked here too so a business that hasn't turned it on never gets a
  // sign-up page made for every job. The gateway checks it again on send.
  const prefs = await prisma.providerPreferences.findUnique({
    where: { tenantId: input.providerProfileId },
    select: { channelPolicy: true },
  });
  if (!resolveCustomerMessageEnabled(prefs?.channelPolicy, "planOffers", "text")) {
    return { sent: false, reason: "setting_off" };
  }

  const already = await prisma.customerPlanOffer.findUnique({
    where: { bookingId: input.bookingId },
    select: { id: true },
  });
  if (already) return { sent: false, reason: "already_asked" };

  const village = await requestPlanOfferAfterJob({
    providerProfileId: input.providerProfileId,
    bookingId: input.bookingId,
  });
  if (!village.ok) return { sent: false, reason: village.error };
  if (!village.offer) return { sent: false, reason: village.reason };
  const offer = village.offer;

  const phone = offer.customerPhone ? tryNormalizePhone(offer.customerPhone) : null;
  if (!phone) return { sent: false, reason: "no_phone" };

  const body = planOfferAskText({
    firstName: offer.customerFirstName || null,
    businessName: offer.businessName,
    serviceName: offer.serviceName,
    frequency: offer.offer.frequency,
    pricePerVisitCents: offer.offer.pricePerVisitCents,
    seasonStartMonth: offer.offer.seasonStartMonth,
    seasonEndMonth: offer.offer.seasonEndMonth,
    nextSeason: offer.nextSeason,
  });

  // The row goes first (one per job: bookingId is unique), so a yes that
  // comes back fast always finds its offer. The message id is added after.
  let rowId: string;
  try {
    const row = await prisma.customerPlanOffer.create({
      data: {
        tenantId: input.providerProfileId,
        bookingId: input.bookingId,
        customerId: offer.customerId,
        customerPhone: phone,
        signUpUrl: offer.url,
        frequency: offer.offer.frequency,
        pricePerVisitCents: offer.offer.pricePerVisitCents,
        streetWeekday: offer.streetWeekday,
        cardAvailable: offer.cardAvailable,
        askedAt: now,
      },
      select: { id: true },
    });
    rowId = row.id;
  } catch (err) {
    // Another run already holds this job's row.
    if ((err as { code?: string }).code === "P2002") return { sent: false, reason: "already_asked" };
    throw err;
  }

  // Until the gate has the text, the row only stands for a text that went:
  // a refusal or a throw takes it back, so a retry can send and no later yes
  // can match a text that never went.
  let sent = false;
  let result: Awaited<ReturnType<typeof deliverCustomerSms>>;
  try {
    result = await deliverCustomerSms({
      tenantId: input.providerProfileId,
      phoneE164: phone,
      body,
      idempotencyKey: planOfferIdempotencyKey(input.bookingId),
      messageType: "planOffers",
      customerId: offer.customerId,
      bookingId: input.bookingId,
    });
    sent = result.ok;
  } finally {
    if (!sent) {
      await prisma.customerPlanOffer.delete({ where: { id: rowId } }).catch(() => undefined);
    }
  }
  if (!result.ok) {
    logger.info("plan_offer.not_sent", {
      tenantId: input.providerProfileId,
      bookingId: input.bookingId,
      reason: result.reason,
    });
    return { sent: false, reason: result.reason };
  }

  if (result.messageId) {
    await prisma.customerPlanOffer.update({
      where: { id: rowId },
      data: { messageId: result.messageId },
    });
  }
  logger.info("plan_offer.asked", { tenantId: input.providerProfileId, bookingId: input.bookingId });
  return { sent: true, messageId: result.messageId || null };
}
