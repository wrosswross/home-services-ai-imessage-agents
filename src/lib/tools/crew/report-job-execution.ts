import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  clearPendingClockChoices,
  formatSafeJobDayChoices,
  loadSelectedJobDayId,
  storePendingJobExecution,
  storeSelectedJobDayId,
} from "@/lib/crew/clock-prompt-context";
import {
  applyVillageCrewExecution,
  isVillageExecutionAmbiguous,
  type CrewExecutionAction,
} from "@/lib/crew/village-execution";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";
import {
  executionIdempotencyKey,
  inboundTransportId,
} from "@/lib/tools/inbound-transport";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

const ACTION_LABEL: Record<CrewExecutionAction, string> = {
  clock_in: "clocked in",
  pause: "paused",
  resume: "resumed",
  issue: "reported an issue",
  complete: "marked done",
};

async function senderPhoneForActor(actorId: string): Promise<string | null> {
  const actor = await prisma.actor.findUnique({
    where: { id: actorId },
    select: { phoneE164: true },
  });
  return actor?.phoneE164 ? tryNormalizePhone(actor.phoneE164) : null;
}

export const reportJobExecution = createTool({
  name: "report_job_execution",
  description:
    "Clock pause, resume, issue, or done for the sending crew member on an assigned JobDay. " +
    "Use pause when they stop work, resume when they start again, issue when something is wrong on site, " +
    "and complete when they are finished. Only the sender is updated. " +
    "Pass jobDayId when the thread already selected a day or the crew named a specific job. " +
    "If Village returns more than one legal job, ask them to pick the numbered choice.",
  parameters: z.object({
    action: z.enum(["pause", "resume", "issue", "complete"]),
    jobDayId: z
      .string()
      .uuid()
      .optional()
      .describe("Optional JobDay UUID. Omit to use the selected day or today's only assignment."),
    issueReason: z
      .string()
      .max(80)
      .optional()
      .describe("Required for issue. Short reason such as access, weather, or materials."),
    issueNotes: z.string().max(1000).optional(),
  }),
  handler: async ({ action, jobDayId, issueReason, issueNotes }): Promise<string> => {
    const ctx = requireCtx();
    if (ctx.role !== "crew") {
      return formatToolFailed("only a crew member can report job execution.");
    }

    const senderPhoneE164 = await senderPhoneForActor(ctx.actorId);
    if (!senderPhoneE164) {
      return formatToolFailed("could not match this sender to a crew phone.");
    }

    if (action === "issue" && !issueReason?.trim()) {
      return "Need a short issue reason before I can report it.";
    }

    const inboundId = inboundTransportId();
    if (!inboundId) {
      return formatToolFailed("could not bind this action to the inbound message.");
    }

    const selected = jobDayId ?? (await loadSelectedJobDayId(ctx.conversationId)) ?? undefined;

    const village = await applyVillageCrewExecution({
      providerProfileId: ctx.tenantId,
      actorId: ctx.actorId,
      senderPhoneE164,
      action,
      idempotencyKey: executionIdempotencyKey({
        inboundTransportMessageId: inboundId,
        action,
        jobDayId: selected,
      }),
      jobDayId: selected,
      ...(action === "issue" && issueReason
        ? { issue: { reason: issueReason.trim(), notes: issueNotes?.trim() } }
        : {}),
    });

    if (isVillageExecutionAmbiguous(village)) {
      await storePendingJobExecution(ctx.conversationId, {
        action,
        choices: village.choices,
        ...(action === "issue" && issueReason
          ? { issue: { reason: issueReason.trim(), notes: issueNotes?.trim() } }
          : {}),
      });
      return formatSafeJobDayChoices(village.choices);
    }

    if (!village.ok) {
      if (village.status === 403 || village.status === 404) {
        return formatToolFailed("you are not assigned to that job.");
      }
      return formatToolFailed("could not update the job. The change did not save.");
    }

    await storeSelectedJobDayId(ctx.conversationId, village.jobDayId);
    await clearPendingClockChoices(ctx.conversationId);
    return formatToolOk(`You ${ACTION_LABEL[action]}.`);
  },
});
