import { z } from "zod";
import { loadUpcomingAvailability } from "@/records/lib/availability/upcoming";
import { providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import { resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";

const MAX_DAYS = 31;

export const getAvailabilityInputSchema = {
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("First day, YYYY-MM-DD in the provider's timezone. Defaults to today."),
  days: z
    .number()
    .int()
    .min(1)
    .max(MAX_DAYS)
    .optional()
    .describe(`Number of days to return (max ${MAX_DAYS}). Defaults to 7.`),
};

/** Open time windows per day, after removing booked jobs. */
export async function getAvailability(
  ctx: McpContext,
  args: { startDate?: string; days?: number },
) {
  const timezone = resolveProviderTimeZone(ctx.timezone);
  const todayKey = providerInstantToWallClock(new Date(), timezone).toISOString().slice(0, 10);
  const startKey = args.startDate ?? todayKey;
  const start = new Date(`${startKey}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) {
    return mcpError("Invalid startDate. Use YYYY-MM-DD.");
  }
  const days = args.days ?? 7;

  const result = await loadUpcomingAvailability({
    providerProfileId: ctx.providerProfileId,
    start,
    days,
  });
  const openDays = result.filter((d) => d.slots.length > 0).length;

  return mcpSuccess({
    summary: `${openDays} of ${days} day${days === 1 ? "" : "s"} have open time starting ${startKey}. Times are local to ${timezone}.`,
    timezone,
    days: result,
  });
}
