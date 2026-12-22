// Prospect route tools: save where their day starts, then plan up to 5 stops.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { commsAppBase } from "@/lib/documents/document-delivery";
import { prisma } from "@/lib/prisma";
import {
  MAX_ROUTE_STOPS,
  RoutePlanError,
  describeRoutePlan,
  planRoute,
  setHomeBase,
} from "@/lib/prospect/route-plan";
import { sendProspectImage } from "@/lib/prospect/send-image";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

const CLOCK = z
  .string()
  .regex(/^\d{1,2}:\d{2}$/)
  .describe("24h clock, e.g. '10:00' or '13:30'");

export function buildRouteTools(draftId: string) {
  const setHomeBaseTool = createTool({
    name: "set_home_base",
    description:
      "Save where the provider starts and ends their work day (home or shop address). " +
      "Needed once before plan_route.",
    parameters: z.object({ address: z.string() }),
    handler: async ({ address }) => {
      const draft = await prisma.providerSignupDraft.findUnique({ where: { id: draftId } });
      if (!draft) return formatToolFailed("signup draft not found");
      try {
        const updated = await setHomeBase(draft, address);
        return formatToolOk(`Home base saved: ${updated.homeBaseAddress}`);
      } catch (err) {
        if (err instanceof RoutePlanError) return err.message;
        throw err;
      }
    },
  });

  const planRouteTool = createTool({
    name: "plan_route",
    description:
      `Put up to ${MAX_ROUTE_STOPS} stops in the fastest driving order from their home base, ` +
      "respecting any time windows they mention. Sends them a map image, then returns the order, " +
      "arrival times, driving saved, and a one-tap Google Maps link for your reply. " +
      "For a stop that is a customer they already sent you (or a stop they gave an address for before), " +
      "pass just the label. Otherwise pass the address as they wrote it; a street alone is fine. " +
      "Call it with whatever you have: if anything is missing (home base, addresses), it tells you " +
      "everything to ask for in one message. Addresses they give are remembered for next time.",
    parameters: z.object({
      stops: z
        .array(
          z.object({
            label: z.string().describe("What they call it: 'Dana', 'the church on Ponce'"),
            address: z.string().optional(),
            arriveAfter: CLOCK.optional(),
            arriveBefore: CLOCK.optional(),
            serviceMinutes: z
              .number()
              .int()
              .positive()
              .max(600)
              .optional()
              .describe("How long the job takes. Default 45."),
          }),
        )
        .min(1)
        .max(MAX_ROUTE_STOPS),
      homeBase: z
        .string()
        .optional()
        .describe("Where they start the day, if they just told you. Saved for next time."),
      startTime: CLOCK.optional().describe("When they leave home. Default 08:00."),
      returnHome: z.boolean().optional(),
    }),
    handler: async (input) => {
      const draft = await prisma.providerSignupDraft.findUnique({ where: { id: draftId } });
      if (!draft) return formatToolFailed("signup draft not found");
      try {
        const { plan, token } = await planRoute({
          draft,
          stops: input.stops,
          homeBase: input.homeBase,
          startTime: input.startTime,
          returnHome: input.returnHome,
        });
        const sent = await sendProspectImage({
          draft,
          imageUrl: `${commsAppBase()}/api/prospect/map/route/${token}`,
          label: "Route map",
          idempotencyKey: `prospect-route-map:${token}`,
        });
        return formatToolOk(
          `${sent ? "Map image already sent above your reply." : "Map image could not be sent; do not mention a map."}\n` +
            describeRoutePlan(plan) +
            "\nOffer to write a short arrival-time text for each customer that they can send themselves.",
        );
      } catch (err) {
        if (err instanceof RoutePlanError) return err.message;
        throw err;
      }
    },
  });

  return [setHomeBaseTool, planRouteTool];
}
