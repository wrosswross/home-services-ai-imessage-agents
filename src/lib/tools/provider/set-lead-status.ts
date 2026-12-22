// The owner closes a lead in chat ("he went with someone
// else, mark him declined"), with Undo. Village records it (as Vinny, for the
// owner) and returns the change it wrote and the full state before it; the
// card's Undo carries both, and undo_lead_status takes back exactly that
// change. Closing stops Vinny's nudges, since those only go to open Quoted
// leads, and clears any "lead went quiet" item. Nothing is sent to the
// customer. "Lost" is not a status.

import { createHash, randomUUID } from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { resolveGoneQuietTasks } from "@/lib/leads/gone-quiet-task";
import { logger } from "@/lib/logger";
import { inboundTransportId, nextTurnCallIndex } from "@/lib/tools/inbound-transport";
import { cardText, loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import {
  findLeads,
  LEAD_DECLINE_REASONS,
  LEAD_OPEN_STAGES,
  LEAD_OUTCOMES,
  setLeadStatus as setVillageLeadStatus,
  type LeadView,
} from "@/lib/village/leads-client";

import { buildLeadCard, leadStatusLabel, leadStatusPhrase } from "./lead-format";
import { mirrorLeadStatusChange } from "./lead-status-mirror";
import { encodeLeadUndoRef } from "./lead-undo-ref";

/**
 * One key per turn, per lead change call in that turn, and per state of the
 * lead: a retried turn replays Village's answer, while close, Undo, close
 * again (in one turn or across turns) goes through each time.
 */
export function leadStatusKey(target: Pick<LeadView, "id" | "stageAt" | "outcomeAt">, input: object): string {
  const turn = inboundTransportId() ?? randomUUID();
  const call = nextTurnCallIndex("lead-change");
  const digest = createHash("sha256")
    .update(JSON.stringify({ turn, call, id: target.id, stageAt: target.stageAt, outcomeAt: target.outcomeAt, input }))
    .digest("hex")
    .slice(0, 40);
  return `comms:leads.status:${digest}`;
}

export const setLeadStatus = createTool({
  name: "set_lead_status",
  description:
    "Set a lead's status when the owner tells you to: close it as declined (with a reason), unresponsive, or not_a_lead " +
    "(spam, a wrong number, a job they don't do), or set an open stage (new, contacted, quoted, booked). " +
    "Never decide an outcome yourself; ask the owner. There is no 'lost'. " +
    "For declined pass reason: price (too high), competitor (went with someone else), timing, or other, plus the owner's " +
    "note if they gave one. Nothing is sent to the customer. To take back a change from a card's Undo, use undo_lead_status. " +
    "Call get_lead first if you are not sure which person they mean.",
  parameters: z.object({
    customerName: z.string().describe("The person's name, as the owner said it"),
    status: z.enum([...LEAD_OUTCOMES, ...LEAD_OPEN_STAGES]),
    reason: z.enum(LEAD_DECLINE_REASONS).optional().describe("Only for declined"),
    note: z.string().max(500).optional().describe("Only for declined: the owner's words, short"),
  }),
  handler: async ({ customerName, status, reason, note }): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    // Reopening needs closed leads too; closing wants the open one.
    const reopening = (LEAD_OPEN_STAGES as readonly string[]).includes(status);
    const found = await findLeads(ctx.tenantId, { name: customerName, includeClosed: reopening });
    if (!found.ok) return formatToolFailed(`could not find ${customerName}'s lead (${found.error})`);
    if (found.leads.length === 0) {
      return `No ${reopening ? "" : "open "}lead for ${customerName}. Nothing was changed.`;
    }
    const names = new Set(found.leads.map((l) => l.customerName.toLowerCase()));
    if (names.size > 1) {
      return `More than one person matches: ${found.leads.map((l) => l.customerName).join(", ")}. Ask which one. Nothing was changed.`;
    }
    const target = found.leads[0]!;
    if (target.status === status && (status !== "declined" || target.outcomeReason === (reason ?? null))) {
      return `${target.customerName} is already ${leadStatusPhrase(target)}. Nothing was changed.`;
    }

    const body = {
      status,
      reason: status === "declined" ? (reason ?? null) : null,
      note: status === "declined" ? (note ?? null) : null,
    };
    const res = await setVillageLeadStatus(ctx.tenantId, target.id, body, leadStatusKey(target, body));
    if (!res.ok) {
      if (res.body.reason === "another_open") {
        return `${target.customerName} has a newer open lead, so this one can't be reopened. Nothing was changed.`;
      }
      return formatToolFailed(`${target.customerName}'s lead was not changed (${res.error})`);
    }
    const lead = res.lead ?? { ...target, status, outcomeReason: body.reason, open: reopening };

    if (!lead.open) {
      await resolveGoneQuietTasks(ctx.tenantId, lead.id).catch((err) =>
        logger.warn("set_lead_status.resolve_task_failed", { err: String(err) }),
      );
    }
    await mirrorLeadStatusChange(
      ctx.tenantId,
      lead,
      lead.open
        ? `Owner set ${lead.customerName}'s lead to ${leadStatusPhrase(lead)}.`
        : `Owner closed ${lead.customerName}'s lead: ${leadStatusPhrase(lead)}. Vinny won't nudge them again.`,
      "status_set",
    );

    const language = await loadCardLanguage(ctx.tenantId, ctx.conversationId);
    const before = res.before;
    const undo =
      before && res.change
        ? {
            label: cardText(language, "undoLabel"),
            prompt: cardText(language, "undoLeadPrompt", {
              name: lead.customerName,
              status: leadStatusLabel(before.status, language),
              ref: encodeLeadUndoRef({
                leadId: lead.id,
                changeId: res.change.id,
                expectedStatus: lead.status,
                prior: {
                  status: before.status,
                  outcomeReason: before.outcomeReason ?? null,
                  outcomeNote: before.outcomeNote ?? null,
                  byHand: before.byHand,
                  outcomeAt: before.outcomeAt ?? null,
                  ...(typeof before.customerLeadOnly === "boolean"
                    ? { customerLeadOnly: before.customerLeadOnly }
                    : {}),
                },
              }),
            }),
          }
        : undefined;
    const text = [
      `Done: ${lead.customerName} is ${leadStatusPhrase(lead)}.`,
      before ? `It was ${leadStatusPhrase({ status: before.status, outcomeReason: before.outcomeReason })}.` : "",
      lead.open ? "" : "No more nudges go to them. The customer was not messaged.",
      "Confirm in one short line, e.g. \"Done. Chris is declined: went with someone else. I won't text him again.\" " +
        "The card has Undo; don't ask if they're sure.",
    ]
      .filter(Boolean)
      .join("\n");
    return toolResultWithUi(text, buildLeadCard(lead, new Date(), language, undo));
  },
});
