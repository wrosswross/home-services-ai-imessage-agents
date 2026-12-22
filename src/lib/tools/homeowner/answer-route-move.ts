import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { requestFitReply, WEEKDAYS, weekdayName } from "@/lib/route-moves/route-copy";
import { fileRouteRequestNeedsYou } from "@/lib/route-moves/route-needs-you";
import { findRecentRouteMoveForPhone } from "@/lib/route-moves/route-rows";
import { requestVillageRouteDay } from "@/lib/route-moves/village-route";

import { resolveCustomerThreadProvider } from "./provider-link";

// A customer answering the weekly route's day-ahead text ("Starting this week
// we'll mow on Mondays instead of Wednesdays... Does Monday work for you?").
// The business is the thread's provider (on the shared number
// that is the conversation's linked provider, never the house tenant; see
// docs/switchboard.md), and the move is found from the customer's own phone
// for that business, never from the message. A day that fits the route is
// done at once; one that doesn't goes to the owner in Needs You.
export const answerRouteMove = createTool({
  name: "answer_route_move",
  description:
    "Record a customer's answer to the text that moved their plan visit to a new day of the week. " +
    "Use ONLY when they are answering that text. " +
    "answer=ok: the new day works for them. " +
    "answer=other_day: they want a different day of the week (including their old day); set day. " +
    "Don't call for questions you can answer yourself (what time, what day it is now).",
  parameters: z.object({
    answer: z.enum(["ok", "other_day"]),
    day: z.enum(WEEKDAYS).optional().describe("For other_day: the day of the week they asked for"),
  }),
  handler: async ({ answer, day }, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.role !== "homeowner") return "Only the customer can answer their own day change.";

    const actor = await prisma.actor.findUnique({
      where: { id: ctx.actorId },
      select: { phoneE164: true },
    });
    const providerProfileId = await resolveCustomerThreadProvider(ctx);
    const row =
      providerProfileId && actor?.phoneE164
        ? await findRecentRouteMoveForPhone(providerProfileId, actor.phoneE164)
        : null;
    if (!row) return "There's no recent day change for this customer. Answer them normally.";
    const newDay = weekdayName(row.toAt.getUTCDay());

    if (answer === "ok") {
      return `They're fine with ${newDay}s. Thank them in one short line.`;
    }
    if (!day) return "Ask which day of the week works better for them, in one short question.";

    try {
      const result = await requestVillageRouteDay({
        providerProfileId: row.providerProfileId,
        visitId: row.id,
        requestedWeekday: WEEKDAYS.indexOf(day),
      });
      if (!result.ok) {
        return "I couldn't pass this along just now. Say the business will get back to them about the day.";
      }
      if (result.status === "unchanged") {
        return `They're already on ${day}s. Tell them so in one short line.`;
      }
      if (result.status === "fit") {
        return `Done: ${result.customerName} stays on ${day}s. Reply with exactly: "${requestFitReply(result.requestedWeekday)}"`;
      }
      await fileRouteRequestNeedsYou({
        tenantId: row.providerProfileId,
        visitId: row.id,
        customerName: result.customerName,
        requestedWeekday: result.requestedWeekday,
        currentWeekday: result.currentWeekday,
        extraMinutes: result.extraMinutes,
        conversationId: ctx.conversationId,
        customerActorId: ctx.actorId,
      });
      return "Passed to the owner. Tell them you'll check and get back to them. Promise nothing about the day.";
    } catch (err) {
      logger.error("answer_route_move.failed", {
        tenantId: row.providerProfileId,
        visitId: row.id,
        err: err instanceof Error ? err.message : String(err),
      });
      return "I couldn't pass this along just now. Say the business will get back to them about the day.";
    }
  },
});
