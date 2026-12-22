/**
 * The owner's call on a customer's request for another plan day that didn't
 * fit the route (Needs You: "Allow Thursday" or "Keep
 * Tuesday"). Village moves the plan or keeps it; a reply to the customer goes
 * through the send gateway; the Needs You item closes.
 */

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { requestAllowedReply, requestKeptReply, weekdayName } from "@/lib/route-moves/route-copy";
import {
  findOpenRouteRequestTasks,
  resolveRouteRequestNeedsYou,
} from "@/lib/route-moves/route-needs-you";
import { findRouteMoveForTenant } from "@/lib/route-moves/route-rows";
import { settleVillageRouteRequest } from "@/lib/route-moves/village-route";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

export const settleRouteRequest = createTool({
  name: "settle_route_request",
  description:
    "Settle a plan customer's request for a different day of the week that didn't fit the route " +
    "(a Needs You item like 'Kim Vo asked for Thursdays'). " +
    "decision=allow moves their plan to the day they asked for, from their next visit on; " +
    "decision=keep keeps them on the day the route has them. Either way they get a short text. " +
    "Only call after the owner told you which. Use the customer's name from the Needs You item " +
    "(the open item carries which plan visit it is).",
  parameters: z.object({
    customerName: z.string().min(1).max(100),
    decision: z.enum(["allow", "keep"]),
    visitId: z.string().uuid().optional().describe("The item's visit id, when you have it"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return formatToolFailed("Only the business owner can settle a day request.");
    }
    const tasks = await findOpenRouteRequestTasks(ctx.tenantId, {
      visitId: input.visitId ?? null,
      customerName: input.customerName,
    });
    if (tasks.length === 0) {
      return formatToolFailed(`No open day request for ${input.customerName}. Check the name with the owner.`);
    }
    const visitIds = [...new Set(tasks.map((t) => t.visitId))];
    if (visitIds.length > 1) {
      const names = [...new Set(tasks.map((t) => t.customerName))];
      return formatToolFailed(`More than one open day request matches: ${names.join(", ")}. Ask the owner which one.`);
    }
    const row = await findRouteMoveForTenant(ctx.tenantId, visitIds[0]!);
    if (!row) return formatToolFailed("That day request is no longer on the route. Ask the owner what to do.");

    const res = await settleVillageRouteRequest({
      providerProfileId: ctx.tenantId,
      visitId: row.id,
      decision: input.decision,
    });
    if (!res.ok) {
      if (res.error === "not_open") {
        return formatToolFailed(
          `${row.customerName}'s day request was already settled the other way, so nothing changed. Tell the owner and ask what they want.`,
        );
      }
      return formatToolFailed("Village couldn't save that just now. Try again in a minute.");
    }
    await resolveRouteRequestNeedsYou({ tenantId: ctx.tenantId, visitId: row.id, resolvedByActorId: ctx.actorId });

    const asked = weekdayName(res.requestedWeekday);
    const kept = weekdayName(res.currentWeekday);
    const body =
      input.decision === "allow"
        ? requestAllowedReply(res.requestedWeekday)
        : requestKeptReply({ requestedWeekday: res.requestedWeekday, keptWeekday: res.currentWeekday });
    const sent =
      row.customerPhone && !res.alreadyDecided
        ? await deliverCustomerSms({
            tenantId: ctx.tenantId,
            phoneE164: row.customerPhone,
            body,
            idempotencyKey: `route-request:${row.id}:${input.decision}`,
            messageType: "routeDayChanges",
            customerId: row.customerId,
            bookingId: row.bookingId,
          })
        : null;
    const what =
      input.decision === "allow"
        ? `${res.customerName} moves to ${asked}s from their next visit.`
        : `${res.customerName} stays on ${kept}s.`;
    if (sent && !sent.ok) return formatToolOk(`${what} The text to them didn't go (${sent.reason}).`);
    return formatToolOk(sent ? `${what} They were told.` : what);
  },
});
