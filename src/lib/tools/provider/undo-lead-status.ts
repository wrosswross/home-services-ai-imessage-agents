// The Undo on a lead card. Its prompt carries a
// [lead-undo:...] reference with the lead, the change and the exact state
// before it (lead-undo-ref.ts). Village takes back that one change and
// refuses if the lead moved on since (a booking, a later status), so Undo
// never clears a booking. Nothing is sent to the customer.

import { createHash, randomUUID } from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { inboundTransportId, nextTurnCallIndex } from "@/lib/tools/inbound-transport";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import { restoreLead } from "@/lib/village/leads-client";

import { buildLeadCard, leadStatusLabel, leadStatusPhrase } from "./lead-format";
import { mirrorLeadStatusChange } from "./lead-status-mirror";
import { decodeLeadUndoRef } from "./lead-undo-ref";

export const undoLeadStatus = createTool({
  name: "undo_lead_status",
  description:
    "Take back a lead status change when the owner taps Undo on a lead card. Their message carries a " +
    "[lead-undo:...] reference: pass it exactly as written. Puts the lead back exactly as it was before that change. " +
    "If the lead moved on since (they booked, or the status changed again), nothing is changed and you say so. " +
    "Without a reference, use set_lead_status instead.",
  parameters: z.object({
    ref: z.string().describe("The [lead-undo:...] reference from the owner's message, exactly as written"),
  }),
  handler: async ({ ref }): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const undo = decodeLeadUndoRef(ref);
    if (!undo) return "That Undo can't be read. Ask the owner what the lead should be, then use set_lead_status.";

    const key = `comms:leads.restore:${createHash("sha256")
      .update(
        JSON.stringify({
          turn: inboundTransportId() ?? randomUUID(),
          call: nextTurnCallIndex("lead-change"),
          changeId: undo.changeId,
        }),
      )
      .digest("hex")
      .slice(0, 40)}`;
    const res = await restoreLead(
      ctx.tenantId,
      undo.leadId,
      { changeId: undo.changeId, expectedStatus: undo.expectedStatus, prior: undo.prior },
      key,
    );
    if (!res.ok) {
      const reason = res.body.reason;
      const now = typeof res.body.currentStatus === "string" ? res.body.currentStatus : null;
      if (reason === "state_changed") {
        return (
          `Can't undo: the lead moved on since then${now ? ` (it's ${leadStatusLabel(now as never).toLowerCase()} now)` : ""}. ` +
          "Nothing was changed. Tell the owner in one line, and offer to set the status they want."
        );
      }
      if (res.code === "not_found") return "That change was already undone. Nothing was changed.";
      if (reason === "another_open") {
        return "Can't undo: this person has a newer open lead. Nothing was changed.";
      }
      if (reason === "cannot_restore") {
        return "Can't undo exactly as it was, so nothing was changed. Offer to set the status the owner wants.";
      }
      return formatToolFailed(`the lead was not changed (${res.error})`);
    }
    const lead = res.lead;
    if (!lead) return `Undone. The lead is back to ${leadStatusLabel(undo.prior.status).toLowerCase()}.`;
    await mirrorLeadStatusChange(
      ctx.tenantId,
      lead,
      `Owner undid the change: ${lead.customerName}'s lead is back to ${leadStatusPhrase(lead)}.`,
      "status_undone",
    );
    const language = await loadCardLanguage(ctx.tenantId, ctx.conversationId);
    return toolResultWithUi(
      `Undone: ${lead.customerName} is back to ${leadStatusPhrase(lead)}.\nConfirm in one short line.`,
      buildLeadCard(lead, new Date(), language),
    );
  },
});
