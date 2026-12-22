import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";

export const getCrewRoster = createTool({
  name: "get_crew_roster",
  description:
    "List this business's crew from public.crew_members, with names and contact info. " +
    "Call when someone in this thread asks who's on the crew, team members, or crew phone numbers.",
  parameters: z.object({
    activeOnly: z
      .boolean()
      .default(true)
      .describe("When true, return only active crew members"),
  }),
  handler: async ({ activeOnly }, _opts): Promise<string> => {
    const ctx = requireCtx();
    let roster = await providerData.getCrewRoster(ctx.tenantId);

    if (activeOnly) {
      roster = roster.filter((m) => m.isActive);
    }

    if (roster.length === 0) {
      return activeOnly
        ? "No active crew members on file."
        : "No crew members on file.";
    }

    const lines = roster.map((m) => {
      const phone = m.phone ? ` - ${m.phone}` : "";
      const email = m.email ? ` - ${m.email}` : "";
      const status = !m.isActive ? " (inactive)" : "";
      return `${m.name}${phone}${email}${status}`;
    });

    return lines.join("\n");
  },
});
