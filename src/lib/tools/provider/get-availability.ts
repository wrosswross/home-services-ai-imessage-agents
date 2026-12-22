import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatHoursSummary(slots: providerData.AvailabilitySlot[]): string {
  const active = slots.filter((s) => s.isActive);
  if (active.length === 0) return "Working hours: none saved.";
  return `Working hours: ${active
    .map((s) => `${DAY_NAMES[s.dayOfWeek] ?? `day${s.dayOfWeek}`} ${s.startTime}-${s.endTime}`)
    .join(", ")}`;
}

export const getAvailability = createTool({
  name: "get_availability",
  description:
    "Read the provider's saved recurring weekly working hours. " +
    "Call this before saying hours are not on file. Do not guess.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const slots = await providerData.getRecurringAvailability(ctx.tenantId);
    return formatHoursSummary(slots);
  },
});
