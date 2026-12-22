import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatBookingLocationLine } from "@/lib/delivery/booking-location";
import * as parentData from "@/lib/parent/parent-data";
import { formatBookingSlotLabel, getProviderTimezone } from "@/lib/scheduling/timezone";

export const getMinorNextJob = createTool({
  name: "get_minor_next_job",
  description:
    "Get full details for the single next upcoming job for the linked minor provider, " +
    "including the full address and customer first name. Use when the parent asks " +
    "where their teen is going or when the next job is.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const id = ctx.scopedToProviderProfileId;
    if (!id) return "No linked provider found.";

    const job = await parentData.getMinorNextJob(id);
    if (!job) return "No upcoming jobs right now.";

    const timezone = await getProviderTimezone(id);
    const when = `${job.scheduledAt.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    })} at ${formatBookingSlotLabel(job.scheduledAt, timezone)}`;
    const address = formatBookingLocationLine({
      addressLine1: job.addressLine1,
      city: job.city,
      state: job.state,
      zip: job.zip,
    });

    const lines = [
      `Next job: ${job.serviceCategoryName ?? "service"}`,
      `When: ${when}`,
      `Address: ${address}`,
      `Customer: ${job.customerFirstName ?? "unknown"}`,
    ];
    if (job.estimatedDurationMin) {
      lines.push(`Estimated duration: ${job.estimatedDurationMin} min`);
    }

    return lines.join("\n");
  },
});
