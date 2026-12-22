/**
 * Add or remove a crew member on a job. Two steps: confirmed=false previews
 * (who, which job, pay, whether they get a text); confirmed=true applies with
 * the preview's confirmCode. Village runs the app's own assignment code, so the
 * dispatch, pay snapshot and crew text match adding them from the job sheet.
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
import { requestVillageCrewChange } from "@/lib/crew/village-crew";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

const DATE_KEY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const assignCrewToJob = createTool({
  name: "assign_crew_to_job",
  description:
    "Put a crew member on a job (action=assign) or take them off (action=unassign). " +
    "Name the job by customer and day. ALWAYS call with confirmed=false first: that shows the job, pay, and whether the crew member gets a text, plus a confirmCode, and changes nothing. " +
    "Only after the owner says yes, call again with the same arguments, confirmed=true, and the confirmCode. " +
    "The confirmed call only works after the owner has replied to the preview. " +
    "Adding someone to an upcoming job texts them the details. Removing does not text them.",
  parameters: z.object({
    action: z.enum(["assign", "unassign"]),
    memberName: z.string().min(1).max(100).describe("Crew member's name (full or first)"),
    customerName: z
      .string()
      .max(100)
      .optional()
      .describe("The job's customer name"),
    date: DATE_KEY.optional().describe("The job's day (YYYY-MM-DD)"),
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
      return formatToolFailed("Only the business owner can change crew on a job.");
    }
    if (!input.customerName?.trim() && !input.date) {
      return "Which job? Give me the customer name and the day.";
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
        action: input.action,
        confirmCode: input.confirmCode!,
      });
      if (!check.ok) return formatToolFailed(crewConfirmRefusal(check.reason));
    }

    const result = await requestVillageCrewChange({
      providerProfileId: ctx.tenantId,
      stage: confirmed ? "apply" : "preview",
      action: input.action,
      memberName: input.memberName,
      ...(input.customerName?.trim() ? { customerName: input.customerName.trim() } : {}),
      ...(input.date ? { date: input.date } : {}),
      ...(confirmed && input.confirmCode ? { confirmCode: input.confirmCode.trim() } : {}),
    });

    if (!result.ok) {
      const choices = result.choices?.length ? ` Options: ${result.choices.join("; ")}.` : "";
      if (result.status >= 500) {
        return formatToolFailed(
          "I couldn't reach the schedule just now. You can change crew from the job in the Village app.",
        );
      }
      return formatToolFailed(`${result.error}${choices}`);
    }

    if (result.stage === "preview") {
      await recordCrewChangePreview({
        conversationId: ctx.conversationId,
        action: input.action,
        confirmCode: result.confirmCode,
      });
      return [
        "Preview (nothing changed yet):",
        result.summary,
        "",
        `confirmCode: ${result.confirmCode}`,
        "Ask the owner to confirm. Then call assign_crew_to_job again with the same arguments, confirmed=true and this confirmCode.",
      ].join("\n");
    }
    await clearCrewChangePreview(ctx.conversationId);
    return formatToolOk(result.summary);
  },
});
