import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";

import { runPageChange } from "./run-page-change";

export const updateServiceArea = createTool({
  name: "update_service_area",
  description:
    "Set or change where the provider works, as shown on their booking page: the main area, " +
    "the towns listed, ZIP codes, and how far they travel. " +
    "ALWAYS call with confirmed=false first: that returns exactly what would change and writes nothing. " +
    "Wait for the provider's reply. Only after they say yes, call again with confirmed=true; that saves exactly the preview.",
  parameters: z.object({
    area: z
      .string()
      .optional()
      .describe("Main town or area, e.g. 'Decatur, GA'. Required for the preview."),
    places: z
      .array(z.string())
      .optional()
      .describe(
        "Every town or neighborhood to list on the page. Replaces the saved towns. Omit to keep them.",
      ),
    zips: z
      .array(z.string())
      .optional()
      .describe("5-digit ZIP codes. Replaces the saved list. Omit to keep the saved ZIPs."),
    radiusMiles: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe("How far they travel in miles. Omit to keep it; null clears it."),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider confirms the preview. Defaults to false (nothing written)."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const { confirmed, ...area } = input as typeof input & { confirmed?: boolean };
    if (confirmed === true) return runPageChange(ctx, "area", null, true);
    if (typeof area.area !== "string" || !area.area.trim()) {
      return "Where do they work? Get a town or area, like Decatur, GA.";
    }
    return runPageChange(ctx, "area", area, false);
  },
});
