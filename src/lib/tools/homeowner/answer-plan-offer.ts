import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { PLAN_OFFER_NO_REPLY, planOfferYesReply } from "@/lib/plan-offers/plan-offer-copy";
import { prisma } from "@/lib/prisma";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";

/** A yes long after the ask goes nowhere: the sign-up page has expired by then. */
export const PLAN_OFFER_ANSWER_WINDOW_DAYS = 30;

/**
 * The plan offer this customer can still answer for this business, newest
 * first: one not answered yet, or one they said yes to (a repeat yes, or "can
 * you send that link again", gets the same link). A no closes it.
 */
export async function findOpenPlanOffer(providerProfileId: string, phone: string, now = new Date()) {
  const normalized = tryNormalizePhone(phone);
  if (!normalized) return null;
  return prisma.customerPlanOffer.findFirst({
    where: {
      tenantId: providerProfileId,
      customerPhone: normalized,
      OR: [{ answer: null }, { answer: "yes" }],
      askedAt: { gte: new Date(now.getTime() - PLAN_OFFER_ANSWER_WINDOW_DAYS * 24 * 60 * 60_000) },
    },
    orderBy: { askedAt: "desc" },
    select: { id: true, signUpUrl: true, streetWeekday: true, cardAvailable: true },
  });
}

// A customer answering Vinny's plan offer after a one-time job ("Would you
// like us to take care of your mowing every 2 weeks next season?").
// The offer is found from the customer's own phone for this
// business, never from the message. On the shared number the business comes
// from the customer's thread (resolveCustomerThreadProvider), never the house
// tenant. A yes gets the sign-up link; the plan starts only when they pick it
// up on the page. Village owns the plan; nothing is written there from here.
export const answerPlanOffer = createTool({
  name: "answer_plan_offer",
  description:
    "Record a customer's answer to the text after their one-time job that asked whether they'd like a plan. " +
    "Use ONLY when they are answering that question. answer=yes: they want the plan (send them the sign-up link this returns). " +
    "answer=no: they don't want it right now. Questions about the plan (price, which day) are not an answer: reply to those yourself.",
  parameters: z.object({ answer: z.enum(["yes", "no"]) }),
  handler: async ({ answer }, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.role !== "homeowner") return "Only the customer can answer their own plan offer.";

    const actor = await prisma.actor.findUnique({ where: { id: ctx.actorId }, select: { phoneE164: true } });
    const providerProfileId = await resolveCustomerThreadProvider(ctx);
    const offer =
      providerProfileId && actor?.phoneE164 ? await findOpenPlanOffer(providerProfileId, actor.phoneE164) : null;
    if (!offer) return "There's no open plan offer for this customer. Answer them normally.";

    try {
      // A yes is recorded once (a repeat yes finds the same offer and gets its
      // link again); a no is recorded even after a yes, and closes the offer.
      await prisma.customerPlanOffer.updateMany({
        where: answer === "no" ? { id: offer.id } : { id: offer.id, answer: null },
        data: { answer, answeredAt: new Date() },
      });
    } catch (err) {
      logger.error("answer_plan_offer.failed", {
        tenantId: providerProfileId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
    if (answer === "no") return `Recorded. Reply with exactly: "${PLAN_OFFER_NO_REPLY}"`;
    const reply = planOfferYesReply({
      streetWeekday: offer.streetWeekday,
      cardAvailable: offer.cardAvailable,
      url: offer.signUpUrl,
    });
    return `Recorded: they'd like the plan. Reply with exactly: "${reply}"`;
  },
});
