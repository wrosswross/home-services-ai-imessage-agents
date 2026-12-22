/**
 * Next season's plan renewals from chat ("roll my mowing and lawn plans into
 * next season, 5% more"). Two steps, like the crew writes: confirmed=false
 * shows the review (the chat card) and changes nothing; confirmed=true sends
 * the asks, only with the review's code and after the owner said yes. Village
 * does every write; no plan restarts until a customer says yes.
 */

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  checkRenewalConfirm,
  clearRenewalPreview,
  recordRenewalPreview,
  renewalConfirmRefusal,
} from "@/lib/renewals/pending-renewal-start";
import { resolvePlanHolds } from "@/lib/renewals/plan-holds";
import { buildRenewalCard, leftOutSentence } from "@/lib/renewals/renewal-card";
import { renewalMoney } from "@/lib/renewals/renewal-copy";
import { previewVillageRenewals, startVillageRenewals } from "@/lib/renewals/village-renewals";
import type { RenewalReview } from "@/lib/tools/shared/card-payload";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

/** "Tue, Dec 1 at 10:00 AM" in the owner's zone. */
function formatSendTime(at: Date, timeZone: string): string {
  try {
    const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(at);
    const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
    return `${day} at ${time}`;
  } catch {
    return at.toISOString();
  }
}

export const planRenewals = createTool({
  name: "plan_renewals",
  description:
    "Next season's renewals for seasonal service plans: keep prices, raise them by a percent (rounded to the dollar), " +
    "or set a price per plan type, and who to leave out. Customers who owe money are left out on their own. " +
    "ALWAYS call with confirmed=false first: that shows the review card (plans, prices, who's left out) and a code, and sends nothing. " +
    "Ask the owner if you should send the texts. Only after they say yes, call again with the same arguments, confirmed=true and the code. " +
    "Each customer then gets one text asking to keep their spot and one reminder if they don't answer. " +
    "At the deadline every plan with no yes stops: no answer, a no the owner didn't act on, or a plan left out of the texts. A requested change keeps waiting on the owner. " +
    "No plan restarts without the customer's yes. Use for 'roll my plans into next season', 'renew my lawn plans', 'raise plan prices next year'.",
  parameters: z.object({
    priceMode: z
      .enum(["keep", "raise", "set"])
      .default("keep")
      .describe("keep today's prices, raise by raisePercent, or set each plan type's price"),
    raisePercent: z.number().min(1).max(50).optional().describe("For raise: the percent, e.g. 5"),
    prices: z
      .array(z.object({ key: z.string().min(1).max(16), dollars: z.number().positive().max(10000) }))
      .max(12)
      .optional()
      .describe("For set: the plan type's key from the review and its new price per visit in dollars"),
    leaveOut: z
      .array(
        z.object({
          customerName: z.string().min(1).max(100),
          reason: z.enum(["selling", "owner"]).describe("selling: they're moving or selling; owner: the owner's call"),
        }),
      )
      .max(20)
      .optional()
      .describe("Customers the owner wants left out of the texts"),
    confirmed: z.boolean().optional().default(false),
    code: z.string().max(32).optional().describe("The code from the review. Required when confirmed=true."),
  }),
  handler: async (input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return formatToolFailed("Only the business owner can renew plans.");
    }
    const confirmed = input.confirmed === true;
    if (confirmed && !input.code?.trim()) {
      return formatToolFailed("I need the code from the review. Call again with confirmed=false first.");
    }

    const resolved = await resolvePlanHolds(ctx.tenantId, input.leaveOut ?? []);
    const review: RenewalReview = {
      priceMode: input.priceMode,
      ...(input.priceMode === "raise" ? { raisePercent: input.raisePercent ?? 5 } : {}),
      ...(input.priceMode === "set" && input.prices?.length
        ? { prices: input.prices.map((p) => ({ key: p.key, cents: Math.round(p.dollars * 100) })) }
        : {}),
      ...(resolved.holds.length ? { holds: resolved.holds } : {}),
    };

    if (confirmed) {
      const check = await checkRenewalConfirm({
        conversationId: ctx.conversationId,
        ownerActorId: ctx.actorId,
        code: input.code!,
      });
      if (!check.ok) return formatToolFailed(renewalConfirmRefusal(check.reason));
      const started = await startVillageRenewals(ctx.tenantId, review, input.code!.trim());
      if (!started.ok) {
        if (started.status === 409) {
          return formatToolFailed(
            "Their plans changed since the review (a payment or a plan change). Call again with confirmed=false and show the new review.",
          );
        }
        return formatToolFailed("I couldn't send the renewal texts just now. They can send them from the review in the app.");
      }
      await clearRenewalPreview(ctx.conversationId);
      const noticeAt = started.noticeAt ? new Date(started.noticeAt) : null;
      const when =
        noticeAt && noticeAt.getTime() > Date.now() + 5 * 60_000
          ? ` They go out ${formatSendTime(noticeAt, await getProviderTimezone(ctx.tenantId))}, after this season ends.`
          : " They go out now, quiet hours permitting.";
      const late = started.tooLate > 0 ? ` ${started.tooLate} plan(s) start too soon to ask; tell the owner to call them.` : "";
      return formatToolOk(
        `Renewal asks recorded for ${started.asked} customer(s).${when}${late} ` +
          "Yes answers keep their spot and anything else lands in Needs You. At the deadline, plans with no yes stop, including a no left unsettled and plans left out; a requested change keeps waiting.",
      );
    }

    const preview = await previewVillageRenewals(ctx.tenantId, review);
    if (!preview.ok) {
      return formatToolFailed("I couldn't load the plans just now. They can review renewals from the Plans tab.");
    }
    if (preview.planCount === 0 && preview.heldBack.length === 0) {
      return "No seasonal plans are up for renewal right now. Nothing to send.";
    }
    await recordRenewalPreview({ conversationId: ctx.conversationId, code: preview.code });

    const lines = [
      `Review (nothing sent yet): ${preview.planCount} plans for ${preview.seasonYear ?? "next season"}, worth ${renewalMoney(preview.totalCents)} next season at these prices.`,
      ...preview.groups.map(
        (g) =>
          `- ${g.title} (key ${g.key}): ${g.count} plans, ${renewalMoney(g.oldPriceCents)} to ${renewalMoney(g.newPriceCents)}`,
      ),
      leftOutSentence(preview.heldBack) ?? "No one is left out.",
      ...(resolved.unmatched.length
        ? [`Couldn't find a seasonal plan for: ${resolved.unmatched.join(", ")}. Ask the owner who they meant.`]
        : []),
      preview.reminderLabel ? `Reminder to non-responders: ${preview.reminderLabel}.` : "No reminder (not enough time).",
      preview.respondByLabel ? `No answer by ${preview.respondByLabel}: the plan stops.` : "",
      preview.sampleText ? `The text each customer gets: "${preview.sampleText}"` : "",
      `code: ${preview.code}`,
      "The card shows this. Ask the owner if you should send the texts; on yes, call plan_renewals again with the same arguments, confirmed=true and this code.",
    ].filter(Boolean);

    return toolResultWithUi(lines.join("\n"), buildRenewalCard(preview, review));
  },
});
