import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { loadSeasonRelaunch, RELAUNCH_LIST_MAX } from "@/records/lib/growth/relaunch";

/**
 * Claude cannot text customers, so the plan is Claude writing one personal
 * message per past customer and the owner sending each one.
 */
const DO_NOW = [
  "Lead with the plan: when last season ran, who to bring back first (regulars), and when to start (timing.reachOutFrom).",
  "Then offer to write one short text per customer in toReachOut, in the owner's voice: their first name, their lastService, roughly when you last came by, and an offer to get them on the schedule before the season fills. Add the booking link when bookingPageUrl is set. Under 40 words each, no emoji walls, never one message for everyone.",
  "The owner sends each text themselves from the customer in the Village app, or by texting Vinny. Use get_customer if they want a customer's details.",
  "If otherContacts is above zero, mention those contacts have no job in the last year and offer a separate, gentler note for them.",
].join(" ");

export async function getSeasonRelaunch(ctx: McpContext) {
  const plan = await loadSeasonRelaunch(ctx.providerProfileId, ctx.timezone);
  if (!plan) {
    return mcpError(
      "Provider profile not found for this account. Sign in to Village and finish provider setup.",
    );
  }

  const season = plan.lastSeason;
  const summary = season
    ? `${plan.businessName}: last season ran ${season.months[0]} to ${season.months[season.months.length - 1]} with ${season.jobs} jobs for ${season.customers} customers (${season.repeatCustomers} came back more than once). ${plan.toReachOut.count} have nothing booked yet${plan.timing ? `; start reaching out ${plan.timing.reachOutFrom}, ${plan.timing.weeksBefore} weeks before the season starts ${plan.timing.seasonStarts}` : ""}.`
    : `${plan.businessName}: no jobs in the last 12 months, so there is no past season to build on yet.`;

  return mcpSuccess({
    summary,
    ...plan,
    toReachOut: {
      ...plan.toReachOut,
      note:
        plan.toReachOut.count > RELAUNCH_LIST_MAX
          ? `Showing the top ${RELAUNCH_LIST_MAX} of ${plan.toReachOut.count}, regulars first.`
          : undefined,
    },
    doNow: DO_NOW,
  });
}
