import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";

import { runPageChange } from "./run-page-change";

export const updatePageText = createTool({
  name: "update_page_text",
  description:
    "Set or change the booking page headline (up to 200 characters) and description (up to 1000). " +
    "Write it in the provider's own voice from what they told you; offer a draft if they ask. " +
    "ALWAYS call with confirmed=false first: that returns exactly what would change and writes nothing. " +
    "Wait for the provider's reply. Only after they say yes, call again with confirmed=true; that saves exactly the preview.",
  parameters: z.object({
    headline: z
      .string()
      .max(200)
      .optional()
      .describe("Short line under the business name, e.g. 'Driveways and siding, done right'."),
    description: z
      .string()
      .max(1000)
      .optional()
      .describe("A few sentences about the business: what they do, where, why customers pick them."),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider confirms the preview. Defaults to false (nothing written)."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const { headline, description, confirmed } = input as {
      headline?: unknown;
      description?: unknown;
      confirmed?: boolean;
    };
    if (confirmed === true) return runPageChange(ctx, "text", null, true);
    if (headline === undefined && description === undefined) {
      return "Pass a headline, a description, or both.";
    }
    return runPageChange(
      ctx,
      "text",
      {
        ...(headline !== undefined ? { headline } : {}),
        ...(description !== undefined ? { description } : {}),
      },
      false,
    );
  },
});
