/**
 * Record that the owner paid a crew member. Two steps, like
 * propose_settings_change: confirmed=false previews exactly which jobs and how
 * much; confirmed=true applies it, and only with the confirmCode from that
 * preview. Village does the write (the same function as the app's payroll
 * drawer) and refuses if anything changed since the preview.
 */

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  checkCrewChangeConfirm,
  clearCrewChangePreview,
  crewConfirmRefusal,
  recordCrewChangePreview,
} from "@/lib/crew/pending-crew-change";
import {
  CREW_PAYMENT_METHODS,
  requestVillageCrewChange,
} from "@/lib/crew/village-crew";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

const DATE_KEY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const markCrewPaid = createTool({
  name: "mark_crew_paid",
  description:
    "Mark crew pay as paid: everything a crew member is owed, or only their jobs for one customer or day. " +
    "ALWAYS call with confirmed=false first. That shows the jobs, amounts, and a confirmCode, and changes nothing. " +
    "Show the owner the preview and ask. Only after they say yes, call again with the same arguments, confirmed=true, and the confirmCode. " +
    "The confirmed call only works after the owner has replied to the preview. " +
    "Village only records the payment; it does not send money. Ask how they paid (cash, Venmo, Zelle, check, payroll app) when they don't say.",
  parameters: z.object({
    memberName: z.string().min(1).max(100).describe("Crew member's name (full or first)"),
    customerName: z
      .string()
      .max(100)
      .optional()
      .describe("Only jobs for this customer (first name is fine)"),
    date: DATE_KEY.optional().describe("Only the job on this day (YYYY-MM-DD)"),
    paymentMethod: z
      .enum(CREW_PAYMENT_METHODS)
      .optional()
      .describe("How the owner paid"),
    includeWaitingApproval: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Also approve hours still waiting on the owner and mark those paid. Only when the owner said the amounts are right.",
      ),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the owner approved the preview. Defaults to false (preview only)."),
    confirmCode: z
      .string()
      .max(20)
      .optional()
      .describe("The confirmCode from the preview. Required when confirmed=true."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return formatToolFailed("Only the business owner can mark crew pay.");
    }
    const confirmed = input.confirmed === true;
    if (confirmed && !input.confirmCode?.trim()) {
      return formatToolFailed(
        "I need the confirmCode from the preview. Call again with confirmed=false to get a fresh one.",
      );
    }

    if (confirmed) {
      // The owner must have replied since the preview: never preview and
      // confirm in the same turn.
      const check = await checkCrewChangeConfirm({
        conversationId: ctx.conversationId,
        ownerActorId: ctx.actorId,
        action: "mark_paid",
        confirmCode: input.confirmCode!,
      });
      if (!check.ok) return formatToolFailed(crewConfirmRefusal(check.reason));
    }

    const result = await requestVillageCrewChange({
      providerProfileId: ctx.tenantId,
      stage: confirmed ? "apply" : "preview",
      action: "mark_paid",
      memberName: input.memberName,
      ...(input.customerName ? { customerName: input.customerName } : {}),
      ...(input.date ? { date: input.date } : {}),
      ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
      ...(input.includeWaitingApproval ? { includeWaitingApproval: true } : {}),
      ...(confirmed && input.confirmCode ? { confirmCode: input.confirmCode.trim() } : {}),
    });

    if (!result.ok) {
      const choices = result.choices?.length ? ` Options: ${result.choices.join("; ")}.` : "";
      if (result.status >= 500) {
        return formatToolFailed(
          "I couldn't reach payroll just now. You can mark it paid in Crew > Payroll in the Village app.",
        );
      }
      return formatToolFailed(`${result.error}${choices}`);
    }

    if (result.stage === "preview") {
      await recordCrewChangePreview({
        conversationId: ctx.conversationId,
        action: "mark_paid",
        confirmCode: result.confirmCode,
      });
      return [
        "Preview (nothing changed yet):",
        result.summary,
        "",
        `confirmCode: ${result.confirmCode}`,
        "Ask the owner to confirm. Then call mark_crew_paid again with the same arguments, confirmed=true and this confirmCode.",
      ].join("\n");
    }
    await clearCrewChangePreview(ctx.conversationId);
    return formatToolOk(result.summary);
  },
});
