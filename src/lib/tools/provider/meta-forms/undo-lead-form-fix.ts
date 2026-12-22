// The Undo on a form fix card. Its prompt carries a
// [form-fix-undo:...] reference naming the fix Village logged; Village puts
// the form's matches back exactly as they were, and refuses if they moved on.

import { createHash, randomUUID } from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { inboundTransportId, nextTurnCallIndex } from "@/lib/tools/inbound-transport";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { undoMetaFormFix } from "@/lib/village/meta-forms-client";

import { decodeFormFixUndoRef } from "./undo-ref";

export const undoLeadFormFix = createTool({
  name: "undo_lead_form_fix",
  description:
    "Take back a lead form fix when the owner taps Undo on its card. Their message carries a " +
    "[form-fix-undo:...] reference: pass it exactly as written. Without a reference, ask what it should be and " +
    "use fix_lead_form_match.",
  parameters: z.object({
    ref: z.string().describe("The [form-fix-undo:...] reference from the owner's message, exactly as written"),
  }),
  handler: async ({ ref }): Promise<string> => {
    const ctx = requireCtx();
    const fixId = decodeFormFixUndoRef(ref);
    if (!fixId) return "That Undo can't be read. Ask the owner what the match should be, then use fix_lead_form_match.";
    const key = `comms:meta.form_fix_undo:${createHash("sha256")
      .update(
        JSON.stringify({
          turn: inboundTransportId() ?? randomUUID(),
          call: nextTurnCallIndex("meta-form-fix"),
          fixId,
        }),
      )
      .digest("hex")
      .slice(0, 40)}`;
    const res = await undoMetaFormFix(ctx.tenantId, fixId, key);
    if (!res.ok) {
      const reason = typeof res.body.reason === "string" ? res.body.reason : "";
      if (reason === "already_undone") return "That fix was already undone. Nothing was changed.";
      if (reason === "state_changed") {
        return "Can't undo: the form's matches changed again since. Nothing was changed. Offer to set the match the owner wants.";
      }
      if (res.code === "not_found") return "That fix can't be found. Nothing was changed.";
      return formatToolFailed(`the form was not changed (${res.error})`);
    }
    return `Undone: ${res.form?.formName ?? "the form"} is back to how it was.\nConfirm in one short line.`;
  },
});
