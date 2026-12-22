import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { commitPendingOffer, loadPendingOffer } from "@/lib/renewals/pending-offer";
import { renewalMoney, renewalYesReply } from "@/lib/renewals/renewal-copy";
import { recordRenewalEvent } from "@/lib/renewals/renewal-events";
import { fileRenewalNeedsYou, resolveRenewalNeedsYou } from "@/lib/renewals/renewal-needs-you";
import {
  findOpenRenewalForPhone,
  findRecentlyClosedRenewalForPhone,
  type RenewalRow,
} from "@/lib/renewals/renewal-rows";
import { answerVillageRenewal } from "@/lib/renewals/village-renewals";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";

const SAVE_FAILED_REPLY = "I couldn't save their answer just now. Say the business will follow up, and promise nothing.";

// A customer answering their plan renewal ask ("Would you like us to keep
// your spot?"). The open ask is found from the
// customer's own phone for this business, never from the message. Village
// records the answer (source "customer"): only their yes keeps their spot
// (and re-authorizes a saved card at a new price). Every no (a price
// objection is a no with reason price) and a change go to the owner in Needs
// You: the plan stays open until the owner picks End plan or
// makes an offer. A no the owner hasn't acted on by the deadline ends the
// plan with the customer's reason; a change keeps waiting on the owner. A yes
// after the plan stopped, or an answer that didn't save, also reaches the
// owner.
export const answerPlanRenewal = createTool({
  name: "answer_plan_renewal",
  description:
    "Record a customer's answer to the plan renewal text that asked whether to keep their spot next season. " +
    "Use ONLY when they are answering that question. " +
    "answer=yes: they want to keep their spot. " +
    "answer=no: they don't want to continue (moving, selling, don't need it, unhappy). Pass noReason and what they said in detail. The owner decides what happens next; if they don't before the renewal deadline, the plan ends. " +
    "answer=price: they push back on the price (too high, can you keep the old price). It counts as a no: the owner decides, and if they don't before the deadline the plan ends. " +
    "answer=change: they want something different (another day, how often, a different service). The owner decides; it keeps waiting on them past the deadline. " +
    "Do not call for questions you can answer yourself (what day, what price); answer those and let them decide.",
  parameters: z.object({
    answer: z.enum(["yes", "no", "price", "change"]),
    noReason: z
      .enum(["customer_moved", "quality", "other"])
      .optional()
      .describe("For no: customer_moved when moving or selling, quality when unhappy with the work, else other"),
    detail: z
      .string()
      .max(300)
      .optional()
      .describe(
        "For no, price or change: what they said, in one short sentence for the owner, e.g. 'Asked to go from weekly to every 2 weeks next season.'",
      ),
  }),
  handler: async ({ answer, noReason, detail }, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.role !== "homeowner") return "Only the customer can answer their own renewal.";

    const actor = await prisma.actor.findUnique({
      where: { id: ctx.actorId },
      select: { phoneE164: true },
    });
    const phone = actor?.phoneE164 ?? null;
    // On the shared number a 1:1 customer thread belongs to the house tenant,
    // linked to the business; in a group the tenant is the business. Never
    // the house tenant itself (docs/switchboard.md).
    const providerProfileId = await resolveCustomerThreadProvider(ctx);
    if (!providerProfileId) {
      return "There's no open renewal question for this customer. Answer them normally.";
    }
    const row = phone ? await findOpenRenewalForPhone(providerProfileId, phone) : null;
    const needsYou = (target: RenewalRow, situation: Parameters<typeof fileRenewalNeedsYou>[0]["situation"], text: string) =>
      fileRenewalNeedsYou({
        row: target,
        situation,
        detail: text,
        conversationId: ctx.conversationId,
        customerActorId: ctx.actorId,
        noReason: answer === "no" ? (noReason ?? "other") : answer === "price" ? "price" : null,
      });

    if (!row) {
      // Their plan already stopped: a yes now is the owner's call.
      const closed = phone && answer === "yes"
          ? await findRecentlyClosedRenewalForPhone(providerProfileId, phone)
          : null;
      if (closed) {
        await needsYou(closed, "late_yes", detail ?? "");
        return "Their plan already stopped for next season. Thank them and say the business will reach out about starting again. Promise nothing.";
      }
      return "There's no open renewal question for this customer. Answer them normally.";
    }

    const event = (moment: "yes" | "no" | "change", summary: string) =>
      recordRenewalEvent({
        tenantId: row.providerProfileId,
        renewalId: row.id,
        moment,
        summary,
        conversationId: ctx.conversationId,
        customerActorId: ctx.actorId,
        metadata: detail ? { detail } : {},
      });

    try {
      if (answer === "yes") {
        // An offer they were texted that Village hasn't saved: save it first,
        // so the yes renews at the offered price and the terms name it. If it
        // still won't save, the yes waits on the owner.
        const pending = await loadPendingOffer(row.providerProfileId, row.id);
        if (pending && !pending.texted) {
          // The owner's offer is being texted: which price this yes means
          // isn't known, so it goes to the owner rather than guess.
          await needsYou(
            row,
            "save_failed",
            `Said yes while your offer of ${renewalMoney(pending.priceCents)} a visit was still being texted.`,
          );
          return SAVE_FAILED_REPLY;
        }
        if (pending && !(await commitPendingOffer({ row, pending }))) {
          await needsYou(
            row,
            "save_failed",
            `Said yes to the offer of ${renewalMoney(pending.priceCents)} a visit, but the offer never saved.`,
          );
          return SAVE_FAILED_REPLY;
        }
        const result = await answerVillageRenewal({
          providerProfileId: row.providerProfileId,
          renewalId: row.id,
          answer: "yes",
          source: "customer",
        });
        if (!result.ok && (result.error === "closed" || result.error === "past_deadline")) {
          await needsYou(row, "late_yes", detail ?? "");
          return "Their plan already stopped for next season. Thank them and say the business will reach out about starting again. Promise nothing.";
        }
        if (!result.ok || result.answer !== "yes") {
          await needsYou(row, "save_failed", `Said yes to keeping their ${row.planName} spot.`);
          return SAVE_FAILED_REPLY;
        }
        // Their yes settles any change or no still waiting on the owner.
        await resolveRenewalNeedsYou({ tenantId: row.providerProfileId, renewalId: row.id });
        if (result.autopayTurnedOff) await needsYou(row, "autopay_off", "");
        await event("yes", `${row.customerName} kept their ${row.planName} spot for ${row.seasonYear}`);
        const firstVisitAt = result.firstVisitAt ? new Date(result.firstVisitAt) : row.firstVisitAt;
        const reply = firstVisitAt
          ? renewalYesReply({ firstVisitAt, timeZone: row.timeZone })
          : "You're all set for next season.";
        return `Recorded: ${row.customerName} keeps their spot. Reply with exactly: "${reply}"`;
      }

      // no, price, change: recorded for the customer; the owner decides.
      const said =
        detail?.trim() ||
        (answer === "price"
          ? "Said the new price is too high."
          : answer === "no"
            ? "Said they don't want to keep their spot."
            : "Asked for a change next season.");
      // A price objection is a no with reason price (every no goes to the owner).
      const isNo = answer === "no" || answer === "price";
      const recorded = await answerVillageRenewal({
        providerProfileId: row.providerProfileId,
        renewalId: row.id,
        answer: isNo ? "no" : "change",
        source: "customer",
        ...(isNo ? { reason: answer === "price" ? "price" : (noReason ?? "other") } : {}),
        note: said,
      });
      if (!recorded.ok) {
        await needsYou(row, "save_failed", said);
        return SAVE_FAILED_REPLY;
      }
      await needsYou(row, answer === "no" ? "no" : answer, said);
      await event(isNo ? "no" : "change", `${row.customerName}: ${said}`);
      return "Passed to the owner. Thank them and say you'll check and get back to them. Promise nothing about price, schedule or their plan.";
    } catch (err) {
      logger.error("answer_plan_renewal.failed", {
        tenantId: providerProfileId,
        renewalId: row.id,
        err: err instanceof Error ? err.message : String(err),
      });
      await needsYou(row, "save_failed", detail ?? "").catch(() => undefined);
      return SAVE_FAILED_REPLY;
    }
  },
});
