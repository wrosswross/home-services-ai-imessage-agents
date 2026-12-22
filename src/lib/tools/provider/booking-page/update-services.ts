import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";

import { runPageChange } from "./run-page-change";

const PRICE_HINT =
  "Price in CENTS. $150 → 15000. Do NOT pass dollars. For 'call for a quote' use pricingType starts_at with 0.";

const change = z.object({
  action: z.enum(["add", "update", "remove"]),
  service: z
    .string()
    .optional()
    .describe("update/remove: the service's current name, as get_service_menu shows it."),
  name: z.string().optional().describe("add: the new service's name. update: a new name, to rename it."),
  priceCents: z.number().int().optional().describe(PRICE_HINT),
  pricingType: z
    .enum(["flat", "hourly", "per_unit", "starts_at"])
    .optional()
    .describe("flat (default), hourly, per_unit (needs unitLabel), or starts_at ('from $X')."),
  unitLabel: z.string().optional().describe("For per_unit, e.g. 'sq ft', 'bag', 'car'."),
  description: z.string().optional().describe("Short description shown on the booking page."),
});

export const updateServices = createTool({
  name: "update_services",
  description:
    "Add, rename, reprice, or remove services on the provider's booking page and menu. " +
    "Call get_service_menu first so you use the real service names. " +
    "ALWAYS call with confirmed=false first: that returns exactly what would change and writes nothing. " +
    "Read the changes back and wait for the provider's reply. Only after they say yes, call again with confirmed=true; that saves exactly the preview. " +
    "A removed service with past jobs or quotes is archived, not deleted.",
  parameters: z.object({
    changes: z.array(change).max(20).optional().describe("Required for the preview. Not needed with confirmed=true."),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider confirms the preview. Defaults to false (nothing written)."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (input.confirmed === true) return runPageChange(ctx, "services", null, true);
    // runAgentLoop can skip Zod; Village validates every field before writing.
    const changes = (input as { changes?: unknown }).changes;
    if (!Array.isArray(changes) || changes.length === 0) {
      return "Which services should change? Give a name and price for each.";
    }
    return runPageChange(ctx, "services", changes, false);
  },
});
