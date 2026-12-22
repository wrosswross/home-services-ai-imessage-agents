// The owner fixes one of Vinny's matches on a lead
// form, in chat, with Undo. Village saves it as the owner's and logs the maps
// before and after; the card's Undo names that fix. Nothing is sent to anyone.

import { createHash, randomUUID } from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { inboundTransportId, nextTurnCallIndex } from "@/lib/tools/inbound-transport";
import { card } from "@/lib/tools/shared/card";
import { cardText, loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import {
  fixMetaForm,
  listMetaForms,
  META_PICKER_TARGETS,
  type MetaFormFixChange,
} from "@/lib/village/meta-forms-client";

import { describeFix } from "./format";
import { encodeFormFixUndoRef } from "./undo-ref";

const REFUSALS: Record<string, string> = {
  unchanged: "That's already how it's matched. Nothing was changed.",
  address_by_key:
    "That's one of Facebook's standard address fields; it always maps by itself and can't be changed.",
  unknown_question: "That question isn't on the form. Call get_lead_form_matches and use a key from it.",
  unknown_service: "That service isn't on the menu. Use a serviceId from get_lead_form_matches.",
  no_service_question:
    "No question on that form gives the service, so answers can't go to one. Offer to set a question as the service first.",
};

export const fixLeadFormMatch = createTool({
  name: "fix_lead_form_match",
  description:
    "Fix how Vinny reads a Meta lead form when the owner says it's wrong: send an answer to one of their services " +
    "(answer + serviceId, or serviceId null for no service), or change what a question is used as (questionKey + " +
    "target: service, address, timing, note or skip). Call get_lead_form_matches first for the ids. One fix per call. " +
    "The card has Undo, so confirm in one line; don't ask if they're sure. Only future leads read the new match.",
  parameters: z.object({
    formId: z.string().min(1).max(64),
    answer: z.string().min(1).max(200).optional().describe("The answer as the form shows it, for an answer fix"),
    serviceId: z.string().uuid().nullable().optional().describe("For an answer fix: the service, or null for none"),
    questionKey: z.string().min(1).max(200).optional().describe("For a question fix: the question's key"),
    target: z.enum(META_PICKER_TARGETS).optional().describe("For a question fix: what the question is used as"),
  }),
  handler: async ({ formId, answer, serviceId, questionKey, target }): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    let change: MetaFormFixChange;
    if (answer && serviceId !== undefined) change = { kind: "answer", answer, serviceId };
    else if (questionKey && target) change = { kind: "question", key: questionKey, target };
    else return "Give either answer and serviceId, or questionKey and target. Nothing was changed.";

    const key = `comms:meta.form_fix:${createHash("sha256")
      .update(
        JSON.stringify({
          turn: inboundTransportId() ?? randomUUID(),
          call: nextTurnCallIndex("meta-form-fix"),
          formId,
          change,
        }),
      )
      .digest("hex")
      .slice(0, 40)}`;
    const res = await fixMetaForm(ctx.tenantId, { formId, change }, key);
    if (!res.ok) {
      if (res.code === "not_found") return "That form isn't connected. Nothing was changed.";
      const reason = typeof res.body.reason === "string" ? res.body.reason : "";
      return REFUSALS[reason] ?? formatToolFailed(`the form was not changed (${res.error})`);
    }

    // Village answers with the form after the fix; fall back to a fresh read for names.
    const form =
      res.form ??
      (await listMetaForms(ctx.tenantId).then((r) => (r.ok ? r.forms.find((f) => f.formId === formId) : null)));
    const line = form ? describeFix(form, change) : "Done.";
    const language = await loadCardLanguage(ctx.tenantId, ctx.conversationId);
    const undo = res.fixId
      ? {
          label: cardText(language, "undoLabel"),
          prompt: cardText(language, "undoFormFixPrompt", { ref: encodeFormFixUndoRef(res.fixId) }),
        }
      : undefined;
    // The card contract has no form entity: a record with no id has no Open
    // link, and carries the Undo.
    const ui = form
      ? card("record", {
          entity: "customer",
          title: form.formName,
          subtitle: line,
          ...(undo ? { quickReply: undo } : {}),
        })
      : null;
    const text = [
      `Done: ${line}`,
      "Only leads from now on read it this way.",
      'Confirm in one short line, e.g. "Got it. Mulch answers on the Fall cleanup form now go to Mulch install." ' +
        "The card has Undo; don't ask if they're sure.",
    ].join("\n");
    return ui ? toolResultWithUi(text, ui) : text;
  },
});
