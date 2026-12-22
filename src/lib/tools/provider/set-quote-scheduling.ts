import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as publicWrite from "@/lib/provider/public-write";
import { normalizeDayOfWeek } from "./normalize-day-of-week";

export const setQuoteScheduling = createTool({
  name: "set_quote_scheduling",
  description:
    "Attach a live booking link to an existing quote by recording the provider's " +
    "weekly availability windows and estimated job duration. " +
    "Call this AFTER draft_quote, only when the provider wants to add scheduling. " +
    "For known providers, summarise saved availability first and confirm it applies " +
    "to this job before calling. " +
    "dayOfWeek MUST be an integer: 0=Sunday, 1=Monday, 2=Tuesday, 3=Wednesday, 4=Thursday, 5=Friday, 6=Saturday.",
  parameters: z.object({
    quoteToken: z.string().describe("Token returned by draft_quote"),
    windows: z.array(z.object({
      dayOfWeek:  z.number().int().min(0).max(6).describe("0=Sunday 1=Monday 2=Tuesday 3=Wednesday 4=Thursday 5=Friday 6=Saturday"),
      startTime:  z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM 24-hour"),
      endTime:    z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM 24-hour"),
    })).min(1),
    estimatedDurationMin: z.number().int().positive().describe(
      "How long the job typically takes in minutes",
    ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    // Guards: Zod validation is bypassed in runAgentLoop so params may be missing.
    if (!input.quoteToken || typeof input.quoteToken !== "string") {
      return "Which quote should I add scheduling to? Give me the token (e.g. atl-shine-q-0001).";
    }

    const rawWindows = Array.isArray((input as { windows?: unknown }).windows)
      ? ((input as { windows: unknown[] }).windows)
      : [];
    if (rawWindows.length === 0) {
      return "What days and hours are you available? Give me at least one window (e.g. Sunday 4-6pm).";
    }

    // Coerce dayOfWeek - Claude may pass a string name ("Sunday") or null when
    // Zod validation is bypassed. A null value causes a NOT NULL violation.
    const windows: publicWrite.AvailabilityWindow[] = [];
    for (const w of rawWindows) {
      const raw = w as Record<string, unknown>;
      const day = normalizeDayOfWeek(raw.dayOfWeek);
      if (day === null) {
        return `Couldn't parse day "${String(raw.dayOfWeek)}". Use a day name (Sunday, Monday, …) or a number 0-6.`;
      }
      windows.push({
        dayOfWeek: day,
        startTime: String(raw.startTime ?? ""),
        endTime: String(raw.endTime ?? ""),
      });
    }

    const estimatedDurationMin =
      typeof input.estimatedDurationMin === "number" && input.estimatedDurationMin > 0
        ? input.estimatedDurationMin
        : 60;

    const { bookingUrl } = await publicWrite.attachQuoteScheduling(
      ctx.tenantId,
      input.quoteToken,
      windows,
      estimatedDurationMin,
    );
    return `Booking link added to quote. Share: ${bookingUrl}`;
  },
});
