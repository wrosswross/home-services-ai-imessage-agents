import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as parentData from "@/lib/parent/parent-data";

export const getMinorJobHistory = createTool({
  name: "get_minor_job_history",
  description:
    "Get the recent completed job history for the linked minor provider. " +
    "Shows date, service type, and city for the last several jobs. " +
    "Does not include customer names or dollar amounts.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const id = ctx.scopedToProviderProfileId;
    if (!id) return "No linked provider found.";

    const jobs = await parentData.getMinorJobHistory(id, 10);
    if (jobs.length === 0) return "No completed jobs yet.";

    return jobs
      .map((b) => {
        const date = b.scheduledAt.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        });
        return `${date} - ${b.serviceCategoryName ?? "service"} in ${b.city}, ${b.state}`;
      })
      .join("\n");
  },
});
