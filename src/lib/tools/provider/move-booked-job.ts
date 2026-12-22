import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { resolveImpliedCustomerName } from "@/lib/inbox/resolve-implied-customer";
import { getProviderSnapshot } from "@/lib/provider/provider-data";
import * as publicWrite from "@/lib/provider/public-write";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import { normalizeRescheduleInput } from "@/lib/tools/provider/normalize-calendar-invite-input";
import {
  formatToolFailed,
  formatToolOk,
} from "@/lib/tools/shared/format-tool-result";

export const moveBookedJob = createTool({
  name: "move_booked_job",
  description:
    "Slide an existing booked job for a named customer to a new start time. " +
    "Use when the provider says move David 30 minutes, not for a new visit. " +
    "Pass customerName so you move THEIR job, not the nearest job on the book. " +
    "Does not create a standing plan.",
  parameters: z.object({
    customerName: z.string().describe("Whose job to move"),
    when: z.string().optional().describe("Relative phrase, e.g. Monday at 11:30"),
    startIso: z.string().optional().describe("New start datetime if already known"),
    offsetMinutes: z
      .number()
      .int()
      .optional()
      .describe("Slide the current start by this many minutes (e.g. 30). Prefer this for 'nudge 30 minutes'."),
    durationMinutes: z.number().int().positive().optional(),
    confirmUnusual: z
      .boolean()
      .optional()
      .describe("true only after the owner confirmed the odd time or length an ASK FIRST result asked about"),
    acceptedConsent: z
      .boolean()
      .optional()
      .describe("true only after the customer agreed to move a time they picked themselves"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const implied = await resolveImpliedCustomerName({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      customerName: input.customerName,
    });
    if (implied.status === "confirm" || implied.status === "unknown") {
      return implied.message;
    }

    let scheduledAt: Date | null = null;
    let durationMinutes = input.durationMinutes;

    if (typeof input.offsetMinutes === "number" && input.offsetMinutes !== 0) {
      const current = await publicWrite.findMovableBooking(ctx.tenantId, implied.name);
      if (!current) {
        return `I could not find an upcoming booked job for ${implied.name} to slide.`;
      }
      scheduledAt = new Date(current.scheduledAt.getTime() + input.offsetMinutes * 60_000);
      durationMinutes = durationMinutes ?? current.durationMinutes;
    } else {
      const snapshot = await getProviderSnapshot(ctx.tenantId);
      const timezone = await getProviderTimezone(ctx.tenantId, snapshot?.state ?? null);
      const startIso = typeof input.startIso === "string" ? input.startIso.trim() : "";
      const when = typeof input.when === "string" ? input.when.trim() : "";
      const normalized = normalizeRescheduleInput(
        { startIso: startIso || when, durationMinutes: input.durationMinutes },
        new Date(),
        timezone,
      );
      if (!normalized.ok) return normalized.message;
      // Stored job times are clock-face digits (wall-clock.ts); an offset move
      // above already works in those terms.
      scheduledAt = instantToWallClock(normalized.value.startIso, timezone);
      durationMinutes = normalized.value.durationMinutes ?? durationMinutes;
    }

    try {
      const result = await publicWrite.moveBookedJob({
        tenantId: ctx.tenantId,
        customerName: implied.name,
        scheduledAt,
        durationMinutes,
        confirmUnusual: input.confirmUnusual === true,
        acceptedConsent: input.acceptedConsent === true,
      });
      return formatToolOk(
        `Moved ${implied.name} to ${result.newStartLabel}. Invite ${
          result.inviteUpdated ? "updated" : "not on file"
        }.`,
      );
    } catch (err) {
      // Village asked a question first: pass it through as the ask, not a failure.
      if (err instanceof publicWrite.VillageJobWriteError && err.message.startsWith("ASK FIRST")) {
        return err.message;
      }
      const reason = err instanceof Error ? err.message : String(err);
      return formatToolFailed(`could not move ${implied.name}'s job (${reason})`);
    }
  },
});
