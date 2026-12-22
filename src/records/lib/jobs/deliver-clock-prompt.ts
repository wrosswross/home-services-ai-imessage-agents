import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { prisma } from "@/records/lib/prisma";

export type ClockPromptDeliveryResult = {
  conversationId: string;
  messageId: string;
  externalMessageId: string | null;
};

export type DeliverClockPromptInput = {
  providerProfileId: string;
  bookingId: string;
  jobDayId: string;
  scheduledStartSnapshot: Date;
  crewPhonesE164: string[];
  promptId: string;
  scope?: "group" | "late_assignee";
  lateAssigneePhoneE164?: string;
  lateAssigneeCrewMemberId?: string;
};

/** Audit action for per-recipient late-assignee transport ids. */
export const LATE_ASSIGNEE_PROMPT_AUDIT_ACTION = "job_day.clock_prompt_late";

function snapshotKey(snapshot: Date): string {
  return snapshot.toISOString();
}

export function lateAssigneePromptIdempotencyKey(
  jobDayId: string,
  scheduledStartSnapshot: Date,
  crewMemberId: string,
): string {
  return `clock-prompt-late:${jobDayId}:${snapshotKey(scheduledStartSnapshot)}:${crewMemberId}`;
}

function deliveryFromMetadata(metadata: unknown): ClockPromptDeliveryResult | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const row = metadata as Record<string, unknown>;
  if (typeof row.conversationId !== "string" || typeof row.messageId !== "string") return null;
  return {
    conversationId: row.conversationId,
    messageId: row.messageId,
    externalMessageId:
      typeof row.externalMessageId === "string" && row.externalMessageId
        ? row.externalMessageId
        : null,
  };
}

async function readLateAssigneeDelivery(
  idempotencyKey: string,
): Promise<ClockPromptDeliveryResult | null> {
  const row = await prisma.auditLog.findFirst({
    where: {
      action: LATE_ASSIGNEE_PROMPT_AUDIT_ACTION,
      metadata: { path: ["idempotencyKey"], equals: idempotencyKey },
    },
    select: { metadata: true },
    orderBy: { createdAt: "asc" },
  });
  return deliveryFromMetadata(row?.metadata);
}

async function recordLateAssigneeDelivery(input: {
  promptId: string;
  jobDayId: string;
  crewMemberId: string;
  phoneE164: string | undefined;
  idempotencyKey: string;
  scheduledStartSnapshot: Date;
  delivery: ClockPromptDeliveryResult;
}): Promise<void> {
  await prisma.auditLog.create({
    data: {
      action: LATE_ASSIGNEE_PROMPT_AUDIT_ACTION,
      targetType: "JobDayClockPrompt",
      targetId: input.promptId,
      metadata: {
        jobDayId: input.jobDayId,
        lateAssigneeCrewMemberId: input.crewMemberId,
        lateAssigneePhoneE164: input.phoneE164 ?? null,
        idempotencyKey: input.idempotencyKey,
        scheduledStartSnapshot: input.scheduledStartSnapshot.toISOString(),
        conversationId: input.delivery.conversationId,
        messageId: input.delivery.messageId,
        externalMessageId: input.delivery.externalMessageId,
      },
    },
  });
}

/**
 * Ask the messaging side to deliver the booking-scoped clock prompt and persist
 * the returned conversation / message ids on the JobDayClockPrompt row.
 */
export async function deliverClockPrompt(
  input: DeliverClockPromptInput,
): Promise<ClockPromptDeliveryResult | null> {
  const isLateAssignee = input.scope === "late_assignee" && Boolean(input.lateAssigneeCrewMemberId);
  const idempotencyKey =
    isLateAssignee && input.lateAssigneeCrewMemberId
      ? lateAssigneePromptIdempotencyKey(
          input.jobDayId,
          input.scheduledStartSnapshot,
          input.lateAssigneeCrewMemberId,
        )
      : `clock-prompt:${input.jobDayId}:${snapshotKey(input.scheduledStartSnapshot)}:${input.promptId}`;

  if (isLateAssignee) {
    const replayed = await readLateAssigneeDelivery(idempotencyKey);
    if (replayed) return replayed;
  }

  let response: Response;
  try {
    response = await signedCommsFetch(input.providerProfileId, "/api/inbox/clock-prompt", {
      method: "POST",
      body: JSON.stringify({
        bookingId: input.bookingId,
        jobDayId: input.jobDayId,
        scheduledStartSnapshot: input.scheduledStartSnapshot.toISOString(),
        crewPhonesE164: input.crewPhonesE164,
        idempotencyKey,
        scope: input.scope ?? "group",
        lateAssigneePhoneE164: input.lateAssigneePhoneE164,
        lateAssigneeCrewMemberId: input.lateAssigneeCrewMemberId,
      }),
    });
  } catch (err) {
    if (err instanceof CommsNotConfiguredError) return null;
    throw err;
  }

  const json = (await response.json().catch(() => null)) as
    | ClockPromptDeliveryResult
    | { ok?: boolean; error?: string }
    | null;

  if (!response.ok || !json || !("conversationId" in json) || !("messageId" in json)) {
    return null;
  }

  const externalMessageId =
    typeof json.externalMessageId === "string" && json.externalMessageId
      ? json.externalMessageId
      : null;
  const delivery = {
    conversationId: json.conversationId,
    messageId: json.messageId,
    externalMessageId,
  };

  if (isLateAssignee && input.lateAssigneeCrewMemberId) {
    // JobDayClockPrompt holds one group transport id. Record the late DM
    // as its own audit fact so replay does not overwrite the original prompt.
    await recordLateAssigneeDelivery({
      promptId: input.promptId,
      jobDayId: input.jobDayId,
      crewMemberId: input.lateAssigneeCrewMemberId,
      phoneE164: input.lateAssigneePhoneE164,
      idempotencyKey,
      scheduledStartSnapshot: input.scheduledStartSnapshot,
      delivery,
    });
  } else {
    await prisma.jobDayClockPrompt.update({
      where: { id: input.promptId },
      data: {
        conversationId: json.conversationId,
        messageId: json.messageId,
        externalMessageId,
        sentAt: new Date(),
      },
    });
  }

  return delivery;
}
