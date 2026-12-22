import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { saveHoursNow } from "./booking-page/run-page-change";
import { normalizeDayOfWeek } from "./normalize-day-of-week";

// Weekly hours over text. Village saves them (the same write as the app's
// hours editor), so comms never deletes public.availability rows itself.

export const updateAvailability = createTool({
  name: "update_availability",
  description:
    "Save or change the provider's recurring weekly hours (when customers can book). " +
    "mode add (default) keeps the hours already saved and adds these windows, e.g. 'I can also do Monday evenings 6-8'. " +
    "mode replace swaps out the hours for only the days you send; use it only when the owner restates a whole day, e.g. 'Mondays are 8 to 4 now'. " +
    "Days you don't send stay as they are. " +
    "closedDays removes a weekday from their week for good: use it ONLY when they never work that weekday going forward ('I don't work Saturdays anymore'). " +
    "NEVER use this tool for one specific date or a date range ('not working this Thursday', 'on vacation Dec 20 to Jan 2'): that is set_time_off, which leaves the weekly hours alone. " +
    "Call immediately when the provider states their weekly hours. No confirmation needed; echo what changed. " +
    "dayOfWeek MUST be an integer: 0=Sunday, 1=Monday, 2=Tuesday, 3=Wednesday, 4=Thursday, 5=Friday, 6=Saturday.",
  parameters: z.object({
    mode: z
      .enum(["add", "replace"])
      .optional()
      .default("add")
      .describe("add (default) keeps saved hours; replace swaps the days sent."),
    windows: z
      .array(
        z.object({
          dayOfWeek: z
            .number()
            .int()
            .min(0)
            .max(6)
            .describe("0=Sunday 1=Monday 2=Tuesday 3=Wednesday 4=Thursday 5=Friday 6=Saturday"),
          startTime: z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM 24-hour"),
          endTime: z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM 24-hour"),
        }),
      )
      .optional()
      .default([]),
    closedDays: z
      .array(z.number().int().min(0).max(6))
      .optional()
      .describe(
        "Weekdays they never work from now on, e.g. [6] when they stop working Saturdays for good. Not for a single date or a vacation: use set_time_off.",
      ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    // runAgentLoop bypasses Zod - coerce every day before sending it on.
    const raw = input as { mode?: unknown; windows?: unknown; closedDays?: unknown };
    const rawWindows = Array.isArray(raw.windows) ? raw.windows : [];
    const rawClosed = Array.isArray(raw.closedDays) ? raw.closedDays : [];
    if (rawWindows.length === 0 && rawClosed.length === 0) {
      return "What days and hours should I save? Give me at least one window (e.g. Sunday 4-6pm).";
    }

    const windows: Array<{ dayOfWeek: number; start: string; end: string }> = [];
    for (const w of rawWindows) {
      const rw = w as Record<string, unknown>;
      const day = normalizeDayOfWeek(rw.dayOfWeek);
      if (day === null) {
        return `Couldn't parse day "${String(rw.dayOfWeek)}". Use a day name (Sunday, Monday, …) or a number 0-6.`;
      }
      windows.push({ dayOfWeek: day, start: String(rw.startTime ?? ""), end: String(rw.endTime ?? "") });
    }
    const closedDays: number[] = [];
    for (const d of rawClosed) {
      const day = normalizeDayOfWeek(d);
      if (day === null) return `Couldn't parse day "${String(d)}". Use a day name or a number 0-6.`;
      closedDays.push(day);
    }

    // Village checks times, overlaps (including with saved hours in add mode)
    // and clashes with one-off dates, and explains what to fix.
    return saveHoursNow(ctx, {
      mode: raw.mode === "replace" ? "replace" : "add",
      windows,
      closedDays,
    });
  },
});
