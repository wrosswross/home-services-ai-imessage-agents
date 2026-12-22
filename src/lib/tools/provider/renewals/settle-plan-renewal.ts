/**
 * The owner's call on a renewal reply that landed in Needs You.
 * End plan ends it. Every other choice (offer a price, keep their spot, switch
 * them to what they asked for) texts the customer an offer through the send
 * gateway and waits for their yes: plans don't restart without the customer's
 * yes, and the owner can never say yes for them. The Needs You item closes.
 */

import { randomUUID } from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { markRenewalTextSent } from "@/lib/provider/public-write";
import { renewalMoney, renewalOfferText } from "@/lib/renewals/renewal-copy";
import { recordRenewalEvent } from "@/lib/renewals/renewal-events";
import { resolveRenewalNeedsYou } from "@/lib/renewals/renewal-needs-you";
import { offerRespondBy } from "@/lib/renewals/offer-deadline";
import {
  clearPendingOffer,
  commitPendingOffer,
  dropPendingOffer,
  loadPendingOffer,
  markPendingOfferTexted,
  pendingOfferWaits,
  samePendingOffer,
  savePendingOffer,
  savePendingOfferInVillage,
  stagePendingOffer,
  type StagedOffer,
} from "@/lib/renewals/pending-offer";
import { copyInputFor, findOpenRenewalsByCustomerName } from "@/lib/renewals/renewal-rows";
import { answerVillageRenewal, type RenewalSwitch } from "@/lib/renewals/village-renewals";
import { prisma } from "@/lib/prisma";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

/** The owner's message this turn answers: a stable id for the offer's text. */
async function latestOwnerMessageId(conversationId: string, ownerActorId: string): Promise<string | null> {
  const message = await prisma.message.findFirst({
    where: { conversationId, direction: "inbound", authorActorId: ownerActorId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return message?.id ?? null;
}

export const settlePlanRenewal = createTool({
  name: "settle_plan_renewal",
  description:
    "Settle a plan renewal reply the owner decided on (from Needs You or chat). " +
    "decision=end ends their plan after this season (no text to them). " +
    "decision=offer_price texts them an offer to keep their spot at offerDollars a visit. " +
    "decision=keep texts them an offer to keep their spot at the renewal price. " +
    "decision=switch texts them an offer on the cadence they asked for (frequency, every, dollars). " +
    "Offers only renew the plan when the customer says yes. You can never say yes for them. " +
    "A no the owner hasn't settled by the renewal deadline ends the plan with the customer's reason; a requested change keeps waiting. " +
    "Only call after the owner told you which. Use the customer's name from the Needs You item.",
  parameters: z.object({
    customerName: z.string().min(1).max(100),
    decision: z.enum(["end", "offer_price", "switch", "keep"]),
    offerDollars: z.number().positive().max(10000).optional().describe("For offer_price: price per visit"),
    frequency: z.enum(["weekly", "monthly"]).optional().describe("For switch"),
    every: z.number().int().min(1).max(12).optional().describe("For switch: every N weeks or months"),
    dollars: z.number().positive().max(10000).optional().describe("For switch: price per visit"),
    endReason: z.enum(["price", "customer_moved", "quality", "other"]).optional().describe("For end"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return formatToolFailed("Only the business owner can settle a renewal.");
    }
    const matches = await findOpenRenewalsByCustomerName(ctx.tenantId, input.customerName);
    if (matches.length === 0) {
      return formatToolFailed(`No open renewal for ${input.customerName}. Check the name with the owner.`);
    }
    const names = [...new Set(matches.map((m) => m.customerName))];
    if (names.length > 1) {
      return formatToolFailed(`More than one customer matches: ${names.join(", ")}. Ask the owner which one.`);
    }
    const row = matches[0]!;
    const close = () =>
      resolveRenewalNeedsYou({ tenantId: ctx.tenantId, renewalId: row.id, resolvedByActorId: ctx.actorId });

    if (input.decision === "end") {
      const res = await answerVillageRenewal({
        providerProfileId: ctx.tenantId,
        renewalId: row.id,
        answer: "no",
        source: "owner",
        ...(input.endReason ? { reason: input.endReason } : {}),
        note: "Ended by the owner",
      });
      if (!res.ok) return formatToolFailed("Village couldn't end the plan just now. Try again in a minute.");
      await close();
      await recordRenewalEvent({
        tenantId: ctx.tenantId,
        renewalId: row.id,
        moment: "no",
        summary: `${row.customerName}'s ${row.planName} ended by the owner`,
        customerPhone: row.customerPhone,
      });
      return formatToolOk(`${row.customerName}'s plan ends after this season. No text was sent to them.`);
    }

    let priceCents: number;
    let change: RenewalSwitch | null = null;
    if (input.decision === "offer_price") {
      if (!input.offerDollars) return formatToolFailed("Which price per visit should I offer?");
      priceCents = Math.round(input.offerDollars * 100);
    } else if (input.decision === "switch") {
      if (!input.frequency || !input.dollars) {
        return formatToolFailed("For a switch I need how often and the price per visit.");
      }
      priceCents = Math.round(input.dollars * 100);
      change = { frequency: input.frequency, interval: input.every ?? 1 };
    } else {
      priceCents = row.newPriceCents;
    }

    if (!row.customerPhone || !row.firstVisitAt) {
      return formatToolFailed(
        `There's no number to text ${row.customerName}. Ask the owner to call them; nothing was changed.`,
      );
    }
    const now = new Date();
    const saved = async (messageId: string | null) => {
      await close();
      await markRenewalTextSent({ tenantId: ctx.tenantId, renewalId: row.id, which: "offer", at: now, messageId });
      await recordRenewalEvent({
        tenantId: ctx.tenantId,
        renewalId: row.id,
        moment: "offer_sent",
        summary: `Offered ${row.customerName} their spot at ${renewalMoney(priceCents)} a visit`,
        messageId,
        customerPhone: row.customerPhone,
      });
    };

    // An earlier try at this same offer that Village never saved. Texted:
    // save it now, no second text. Staged but not known to be texted: resume
    // it with its own key and deadline (the gateway won't text twice).
    const pending = await loadPendingOffer(ctx.tenantId, row.id);
    const resume = pending && samePendingOffer(pending, { priceCents, change }) ? pending : null;
    if (resume?.texted) {
      if (!(await commitPendingOffer({ row, pending: resume }))) {
        return formatToolFailed(
          `Village still couldn't save the offer ${row.customerName} already has. No second text was sent. Try again in a few minutes.`,
        );
      }
      await close();
      return formatToolOk(
        `Saved the offer ${row.customerName} already has (${renewalMoney(priceCents)} a visit). No second text was sent. Their yes renews it.`,
      );
    }

    const respondBy = resume
      ? new Date(resume.respondBy)
      : offerRespondBy({
          now,
          currentRespondBy: row.respondBy,
          firstVisitAt: row.firstVisitAt,
          timeZone: row.timeZone,
        });
    if (!respondBy) {
      return formatToolFailed(
        `${row.customerName}'s first visit is too soon to give them a day to answer by text. Ask the owner to call them; nothing was changed.`,
      );
    }
    const copy = copyInputFor({ ...row, newPriceCents: priceCents, respondBy });
    if (!copy) return formatToolFailed("I couldn't word the offer for this plan. Nothing was changed.");

    // One key per owner turn and offer: a re-run of this turn never texts
    // twice; a new offer in a later turn is a new text. Without a turn, a key
    // of its own so two offers never share one.
    const turn = await latestOwnerMessageId(ctx.conversationId, ctx.actorId);
    const offerKey =
      resume?.offerKey ??
      `plan-renewal:${row.id}:offer:${turn ?? `no-turn-${randomUUID()}`}:${priceCents}:${
        change ? `${change.frequency}-${change.interval}` : "same"
      }`;
    const offer = { priceCents, change, respondBy: respondBy.toISOString() };

    // Write the offer to Needs You before the text goes, so a yes right after
    // the text renews at the offered price, never the old one.
    let staged: StagedOffer = { ok: true, createdTaskId: null, previous: null };
    if (!resume) {
      staged = await stagePendingOffer({
        row,
        offer: { ...offer, messageId: null, offerKey, texted: false },
        ownerConversationId: ctx.conversationId,
      }).catch((): StagedOffer => ({ ok: false, createdTaskId: null, previous: null }));
      if (!staged.ok) {
        return formatToolFailed(
          `I couldn't set up the offer for ${row.customerName}, so no text was sent and nothing changed. Try again in a minute.`,
        );
      }
    }

    const sent = await deliverCustomerSms({
      tenantId: ctx.tenantId,
      phoneE164: row.customerPhone,
      body: renewalOfferText({ ...copy, change }),
      idempotencyKey: offerKey,
      messageType: "planRenewals",
      customerId: row.customerId,
    });
    if (!sent.ok) {
      // Nothing went out: forget the offer so no yes can pick it up.
      await dropPendingOffer({ tenantId: ctx.tenantId, renewalId: row.id, staged });
      return formatToolFailed(
        `The offer text didn't go (${sent.reason}), so nothing changed. Ask the owner to call ${row.customerName}.`,
      );
    }
    const messageId = sent.messageId || null;
    await markPendingOfferTexted({ tenantId: ctx.tenantId, renewalId: row.id, offerKey, messageId });

    // Then reopen the ask at the price the text named.
    if (!(await savePendingOfferInVillage({ tenantId: ctx.tenantId, renewalId: row.id, offer }))) {
      // Their yes may have saved it in the meantime (it saves the offer first).
      if (!(await pendingOfferWaits(ctx.tenantId, row.id, offerKey))) {
        return formatToolOk(
          `Texted ${row.customerName} the offer at ${renewalMoney(priceCents)} a visit, and their yes already saved it.`,
        );
      }
      // The customer has the offer but the renewal still holds the old price.
      // The offer stays on the item so a retry saves it without texting again
      // and a yes saves it first.
      const flagged = await savePendingOffer({
        row,
        offer: { ...offer, messageId, offerKey, texted: true },
        ownerConversationId: ctx.conversationId,
      }).catch(() => false);
      return formatToolFailed(
        flagged
          ? `The offer text went to ${row.customerName}, but Village didn't save it. Try the same offer again in a minute; they won't get a second text, and their yes saves it first.`
          : `The offer text went to ${row.customerName}, but Village didn't save it and I couldn't mark it in Needs You. Tell the owner to try the same offer again soon; they won't get a second text.`,
      );
    }
    await clearPendingOffer(ctx.tenantId, row.id);
    await saved(messageId);
    return formatToolOk(
      `Texted ${row.customerName} an offer to keep their spot at ${renewalMoney(priceCents)} a visit. Their yes renews it.`,
    );
  },
});
