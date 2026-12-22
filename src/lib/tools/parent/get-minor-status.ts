import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as parentData from "@/lib/parent/parent-data";

export const getMinorStatus = createTool({
  name: "get_minor_status",
  description:
    "Get a status snapshot for the linked minor provider: business name, " +
    "rating, jobs completed, and whether they are currently accepting work.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const id = ctx.scopedToProviderProfileId;
    if (!id) return "No linked provider found.";

    const snapshot = await parentData.getMinorProviderSnapshot(id);
    if (!snapshot) return "Provider profile not found.";

    const rating =
      snapshot.ratingAvg !== null
        ? `${snapshot.ratingAvg} (${snapshot.ratingCount} review${snapshot.ratingCount === 1 ? "" : "s"})`
        : `No reviews yet`;

    const location = [snapshot.city, snapshot.state].filter(Boolean).join(", ");

    return [
      snapshot.businessName ? `Business: ${snapshot.businessName}` : null,
      location ? `Location: ${location}` : null,
      `Rating: ${rating}`,
      `Jobs completed: ${snapshot.jobsCompleted}`,
      `Accepting work: ${snapshot.isAvailable ? "yes" : "no"}`,
    ]
      .filter((l): l is string => l !== null)
      .join("\n");
  },
});
