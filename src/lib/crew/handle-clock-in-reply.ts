/**
 * Deterministic crew execution before the general agent. Numbered replies
 * apply the stored pending action. Qualifying "here" replies stay clock-in.
 * Unassigned / removed senders are ignored.
 */

import type { AgentLoopResult } from "@/agents/shared/run-loop";
import {
  activeClockPrompts,
  clearPendingClockChoices,
  formatSafeJobDayChoices,
  loadSelectedJobDayId,
  parseClockPrompts,
  parsePendingJobExecution,
  storePendingClockChoices,
  storePendingJobExecution,
  storeSelectedJobDayId,
  type PendingJobExecution,
} from "@/lib/crew/clock-prompt-context";
import {
  isQualifyingClockInReply,
  parseNumberedJobDayChoice,
} from "@/lib/crew/classify-clock-in-reply";
import {
  applyVillageCrewExecution,
  isVillageExecutionAmbiguous,
  type CrewExecutionAction,
} from "@/lib/crew/village-execution";
import { loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";
import { executionIdempotencyKey } from "@/lib/tools/inbound-transport";

export type ClockInReplyResult = AgentLoopResult & {
  handled: true;
  outcome: "clocked_in" | "applied" | "ambiguous" | "ignored";
};

const ACTION_DONE: Record<CrewExecutionAction, string> = {
  clock_in: "clocked in",
  pause: "paused",
  resume: "resumed",
  issue: "reported an issue",
  complete: "marked done",
};

function silentIgnore(): ClockInReplyResult {
  return { handled: true, outcome: "ignored", text: "", toolCalls: [] };
}

function pendingIdempotencyKey(
  action: CrewExecutionAction,
  transportMessageId: string,
  jobDayId: string,
): string {
  if (action === "clock_in") return `clock-in:${transportMessageId}`;
  return executionIdempotencyKey({
    inboundTransportMessageId: transportMessageId,
    action,
    jobDayId,
  });
}

async function applyPendingNumberedChoice(
  ctx: Ctx,
  pending: PendingJobExecution,
  numbered: number,
  senderPhoneE164: string,
  transportMessageId?: string,
): Promise<ClockInReplyResult> {
  const choice = pending.choices[numbered - 1];
  if (!choice) {
    return {
      handled: true,
      outcome: "ambiguous",
      text: formatSafeJobDayChoices(pending.choices),
      toolCalls: [],
    };
  }

  if (!transportMessageId?.trim()) return silentIgnore();

  const village = await applyVillageCrewExecution({
    providerProfileId: ctx.tenantId,
    actorId: ctx.actorId,
    senderPhoneE164,
    action: pending.action,
    idempotencyKey: pendingIdempotencyKey(
      pending.action,
      transportMessageId.trim(),
      choice.jobDayId,
    ),
    jobDayId: choice.jobDayId,
    ...(pending.action === "issue" && pending.issue ? { issue: pending.issue } : {}),
  });

  if (isVillageExecutionAmbiguous(village)) {
    await storePendingJobExecution(ctx.conversationId, {
      ...pending,
      choices: village.choices,
    });
    return {
      handled: true,
      outcome: "ambiguous",
      text: formatSafeJobDayChoices(village.choices),
      toolCalls: [],
    };
  }

  if (!village.ok) {
    if (village.status === 403 || village.status === 404) {
      logger.info("crew_execution.sender_ignored", {
        conversationId: ctx.conversationId,
        action: pending.action,
        status: village.status,
      });
      return silentIgnore();
    }
    logger.warn("crew_execution.village_failed", {
      conversationId: ctx.conversationId,
      action: pending.action,
      status: village.status,
    });
    return silentIgnore();
  }

  await storeSelectedJobDayId(ctx.conversationId, village.jobDayId);
  await clearPendingClockChoices(ctx.conversationId);

  if (pending.action === "clock_in") {
    return {
      handled: true,
      outcome: "clocked_in",
      text: village.replayed ? "You're already clocked in." : "You're clocked in.",
      toolCalls: [],
    };
  }

  return {
    handled: true,
    outcome: "applied",
    text: village.replayed
      ? `Already ${ACTION_DONE[pending.action]}.`
      : `You're ${ACTION_DONE[pending.action]}.`,
    toolCalls: [],
  };
}

export async function handleCrewClockInReply(
  ctx: Ctx,
  body: string,
  senderPhone: string,
  transportMessageId?: string,
): Promise<ClockInReplyResult | null> {
  if (ctx.mode !== "crew_dm" && ctx.mode !== "team_group") return null;
  if (ctx.role !== "crew") return null;

  const facts = await loadCollectedFacts(ctx.conversationId);
  const pending = parsePendingJobExecution(facts);
  const numbered = parseNumberedJobDayChoice(body);
  const qualifying = isQualifyingClockInReply(body);

  if (pending && numbered !== null) {
    const senderPhoneE164 = tryNormalizePhone(senderPhone);
    if (!senderPhoneE164) return silentIgnore();
    return applyPendingNumberedChoice(
      ctx,
      pending,
      numbered,
      senderPhoneE164,
      transportMessageId,
    );
  }

  if (!qualifying) return null;

  const prompts = activeClockPrompts(parseClockPrompts(facts));
  if (prompts.length === 0) return null;

  const senderPhoneE164 = tryNormalizePhone(senderPhone);
  if (!senderPhoneE164) return silentIgnore();

  let jobDayId: string | undefined;
  const selected = await loadSelectedJobDayId(ctx.conversationId);
  if (selected && prompts.some((prompt) => prompt.jobDayId === selected)) {
    jobDayId = selected;
  } else if (prompts.length === 1) {
    jobDayId = prompts[0]!.jobDayId;
  }

  const village = await applyVillageCrewExecution({
    providerProfileId: ctx.tenantId,
    actorId: ctx.actorId,
    senderPhoneE164,
    action: "clock_in",
    idempotencyKey: transportMessageId
      ? `clock-in:${transportMessageId}`
      : `clock-in:${ctx.conversationId}:${body.trim().toLowerCase()}`,
    jobDayId,
  });

  if (isVillageExecutionAmbiguous(village)) {
    await storePendingClockChoices(ctx.conversationId, village.choices);
    return {
      handled: true,
      outcome: "ambiguous",
      text: formatSafeJobDayChoices(village.choices),
      toolCalls: [],
    };
  }

  if (!village.ok) {
    if (village.status === 403 || village.status === 404) {
      logger.info("clock_in.sender_ignored", {
        conversationId: ctx.conversationId,
        status: village.status,
      });
      return silentIgnore();
    }
    logger.warn("clock_in.village_failed", {
      conversationId: ctx.conversationId,
      status: village.status,
    });
    return silentIgnore();
  }

  await storeSelectedJobDayId(ctx.conversationId, village.jobDayId);
  await clearPendingClockChoices(ctx.conversationId);

  return {
    handled: true,
    outcome: "clocked_in",
    text: village.replayed ? "You're already clocked in." : "You're clocked in.",
    toolCalls: [],
  };
}
