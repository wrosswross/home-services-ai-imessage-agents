// What Vinny matched on each lead form, so the owner
// can check it or fix it in chat ("on the fall cleanup form, mulch is our
// mulch install"). Read-only.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { listMetaForms } from "@/lib/village/meta-forms-client";

import { formatMetaFormsForModel } from "./format";

export const getLeadFormMatches = createTool({
  name: "get_lead_form_matches",
  description:
    "Read how Vinny matched the questions on the business's Facebook and Instagram lead forms (Meta lead ads): " +
    "which question gives the service, address, timing and note, and which service each answer goes to. " +
    "Call it before fix_lead_form_match, to get the formId, question keys and serviceIds.",
  parameters: z.object({}),
  handler: async (): Promise<string> => {
    const ctx = requireCtx();
    const res = await listMetaForms(ctx.tenantId);
    if (!res.ok) {
      if (res.code === "not_found") return "This business has no Meta lead ads connected.";
      return formatToolFailed(`could not read the lead forms (${res.error})`);
    }
    return formatMetaFormsForModel(res.forms);
  },
});
