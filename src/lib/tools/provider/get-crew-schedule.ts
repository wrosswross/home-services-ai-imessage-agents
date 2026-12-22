/**
 * Which crew are on which upcoming jobs. Reads Village (same function the
 * Claude connector's list_crew_assignments uses) so both channels list the
 * same people per job. Owner-only: the provider sees everyone's schedule.
 */

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { fetchVillageCrewSchedule } from "@/lib/crew/village-crew";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";

export const getCrewSchedule = createTool({
  name: "get_crew_schedule",
  description:
    "Upcoming jobs with the crew on each one and whether they confirmed, plus jobs with no crew yet. " +
    "Use for 'who is working Saturday', 'what is Alex on this week', 'which jobs still need crew'. " +
    "Relay the returned text as written.",
  parameters: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(31)
      .default(14)
      .describe("How many days ahead, starting today"),
    memberName: z
      .string()
      .max(100)
      .optional()
      .describe("Only jobs this crew member is on (full or first name)"),
  }),
  handler: async ({ days, memberName }, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return formatToolFailed("The crew schedule is only available to the business owner.");
    }
    const result = await fetchVillageCrewSchedule({
      providerProfileId: ctx.tenantId,
      days,
      ...(memberName?.trim() ? { memberName: memberName.trim() } : {}),
    });
    if (!result.ok) {
      return formatToolFailed(
        "I couldn't reach the crew schedule just now. It's on the Calendar and Crew pages in the Village app.",
      );
    }
    return result.text;
  },
});
