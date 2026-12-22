import {
  CUSTOMER_COMMUNICATION_DEFINITIONS,
  resolveCustomerCommunicationPolicy,
  type CustomerCommunicationChannel,
  type CustomerCommunicationControlId,
  type CustomerCommunicationDefinition,
} from "@/lib/provider/customer-communication-policy";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";

const JOB_CONTROL_IDS = [
  "calendarInvites",
  "appointmentConfirmations24h",
  "appointmentReminders30m",
  "statusUpdates",
  "reviewRequests",
] as const satisfies readonly CustomerCommunicationControlId[];

export type JobCommunicationStatus =
  | "upcoming"
  | "queued"
  | "accepted"
  | "delivered"
  | "failed"
  | "cancelled"
  | "skipped";

export type JobCommunicationProjectionItem = {
  id: (typeof JOB_CONTROL_IDS)[number];
  label: string;
  description: string;
  example: string;
  channel: CustomerCommunicationChannel | null;
  timing: string;
  scheduledFor: string | null;
  status: JobCommunicationStatus;
  reason: string | null;
  phase: "booking" | "status" | "completion";
  automationEnabled: boolean;
  effectiveEnabled: boolean;
  customerOverride: boolean | null;
  bodyOverride: string | null;
  hasOutcome: boolean;
};

export type JobCommunicationOutcome = {
  id: JobCommunicationProjectionItem["id"];
  channel: CustomerCommunicationChannel;
  status: Exclude<JobCommunicationStatus, "upcoming">;
  occurredAt: Date;
  reason?: string | null;
};

export type ProjectJobCommunicationsInput = {
  /**
   * Stored Village calendar slot (wall-clock in a UTC column: a 9:00 AM job
   * is `09:00Z`). Converted to a real instant with `timezone` before any
   * send time is derived from it.
   */
  scheduledAt: Date;
  /** Provider IANA zone for `scheduledAt`. Missing or invalid: America/New_York. */
  timezone?: string | null;
  completedAt?: Date | null;
  paidAt?: Date | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  channelPolicy: unknown;
  customerOverrides?: Partial<
    Record<
      CustomerCommunicationControlId,
      boolean | { enabled: boolean; bodyOverride?: string | null }
    >
  >;
  proactiveEnabled: boolean;
  automaticReviewEnabled?: boolean;
  reviewDelayMinutes?: number;
  now?: Date;
  outcomes?: JobCommunicationOutcome[];
};

function getDefinition(
  id: JobCommunicationProjectionItem["id"],
): CustomerCommunicationDefinition {
  const definition = CUSTOMER_COMMUNICATION_DEFINITIONS.find(
    (candidate) => candidate.id === id,
  );
  if (!definition)
    throw new Error(`Missing customer communication definition: ${id}`);
  return definition;
}

function hasValue(value: string | null | undefined): boolean {
  return Boolean(value?.trim());
}

function selectChannel(
  definition: CustomerCommunicationDefinition,
  input: ProjectJobCommunicationsInput,
): CustomerCommunicationChannel | null {
  if (definition.channels.length === 1) return definition.channels[0] ?? null;
  if (hasValue(input.customerPhone) && definition.channels.includes("text"))
    return "text";
  if (hasValue(input.customerEmail) && definition.channels.includes("email"))
    return "email";
  return null;
}

function missingChannelReason(
  channel: CustomerCommunicationChannel | null,
  input: ProjectJobCommunicationsInput,
): string | null {
  if (channel === "email" && !hasValue(input.customerEmail)) {
    return "Skipped because this customer has no email address.";
  }
  if (channel === "text" && !hasValue(input.customerPhone)) {
    return "Skipped because this customer has no phone number.";
  }
  if (!channel) {
    return "Skipped because this customer has no phone number or email address.";
  }
  return null;
}

export function projectionTiming(
  definition: CustomerCommunicationDefinition,
  input: ProjectJobCommunicationsInput,
): {
  phase: JobCommunicationProjectionItem["phase"];
  scheduledFor: Date | null;
  timing: string;
} {
  const schedule = definition.schedule;
  switch (schedule.kind) {
    case "booking_created":
      return {
        phase: "booking",
        scheduledFor: input.now ?? new Date(),
        timing: definition.timing,
      };
    case "before_start": {
      const startsAt = wallClockToInstant(input.scheduledAt, input.timezone);
      const scheduledFor = new Date(
        startsAt.getTime() - schedule.offsetMinutes * 60_000,
      );
      return {
        phase: "booking",
        scheduledFor,
        timing: scheduledFor.toISOString(),
      };
    }
    case "status_change":
      return {
        phase: "status",
        scheduledFor: input.completedAt ?? null,
        timing: input.completedAt
          ? input.completedAt.toISOString()
          : definition.timing,
      };
    case "after_completion": {
      const delayMinutes = input.reviewDelayMinutes ?? schedule.offsetMinutes;
      const scheduledFor = input.completedAt
        ? new Date(input.completedAt.getTime() + delayMinutes * 60_000)
        : null;
      return {
        phase: "completion",
        scheduledFor,
        timing:
          scheduledFor?.toISOString() ??
          (delayMinutes % 60 === 0
            ? `${delayMinutes / 60} ${delayMinutes === 60 ? "hour" : "hours"} after completion`
            : `${delayMinutes} minutes after completion`),
      };
    }
    case "after_paid": {
      const delayMinutes = input.reviewDelayMinutes ?? schedule.offsetMinutes;
      const anchor = input.paidAt ?? null;
      const scheduledFor = anchor
        ? new Date(anchor.getTime() + delayMinutes * 60_000)
        : null;
      return {
        phase: "completion",
        scheduledFor,
        timing:
          scheduledFor?.toISOString() ??
          (delayMinutes % 60 === 0
            ? `${delayMinutes / 60} ${delayMinutes === 60 ? "hour" : "hours"} after payment`
            : `${delayMinutes} minutes after payment`),
      };
    }
    case "payment_recorded":
      return {
        phase: "completion",
        scheduledFor: input.completedAt ?? null,
        timing: input.completedAt
          ? input.completedAt.toISOString()
          : definition.timing,
      };
    case "after_document_sent":
    case "immediate":
    case "on_send":
    case "on_approval":
    case "on_inbound":
    case "on_provider_action":
      return {
        phase: "booking",
        scheduledFor: input.now ?? new Date(),
        timing: definition.timing,
      };
    default: {
      const exhaustive: never = schedule;
      throw new Error(
        `Unsupported job communication schedule: ${(exhaustive as { kind: string }).kind}`,
      );
    }
  }
}

function findLatestOutcome(
  id: JobCommunicationProjectionItem["id"],
  outcomes: JobCommunicationOutcome[],
): JobCommunicationOutcome | null {
  return (
    outcomes
      .filter((outcome) => outcome.id === id)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0] ??
    null
  );
}

/** Build the provider-facing job message preview from the shared policy contract. */
export function projectJobCommunications(
  input: ProjectJobCommunicationsInput,
): JobCommunicationProjectionItem[] {
  const now = input.now ?? new Date();
  const policy = resolveCustomerCommunicationPolicy(input.channelPolicy);
  for (const [id, override] of Object.entries(input.customerOverrides ?? {})) {
    if (typeof override === "boolean") {
      policy[id as CustomerCommunicationControlId] = override;
    } else if (override) {
      policy[id as CustomerCommunicationControlId] = override.enabled;
    }
  }
  const outcomes = input.outcomes ?? [];

  return JOB_CONTROL_IDS.map((id) => {
    const definition = getDefinition(id);
    const channel = selectChannel(definition, input);
    const timing = projectionTiming(definition, { ...input, now });
    const outcome = findLatestOutcome(id, outcomes);
    const hasCustomerOverride = Object.prototype.hasOwnProperty.call(
      input.customerOverrides ?? {},
      id,
    );
    const rawOverride = input.customerOverrides?.[id];
    const customerOverride = hasCustomerOverride
      ? typeof rawOverride === "boolean"
        ? rawOverride
        : (rawOverride?.enabled ?? null)
      : null;
    const bodyOverride =
      typeof rawOverride === "object"
        ? rawOverride.bodyOverride?.trim() || null
        : null;
    const effectiveEnabled =
      input.proactiveEnabled &&
      policy[id] &&
      (id !== "reviewRequests" || input.automaticReviewEnabled === true);

    if (outcome) {
      return {
        id,
        label: definition.label,
        description: definition.description,
        example: bodyOverride ?? definition.example,
        channel: outcome.channel,
        timing: outcome.occurredAt.toISOString(),
        scheduledFor: outcome.occurredAt.toISOString(),
        status: outcome.status,
        reason: outcome.reason?.trim() || null,
        phase: timing.phase,
        automationEnabled: policy[id],
        effectiveEnabled,
        customerOverride,
        bodyOverride,
        hasOutcome: true,
      };
    }

    let reason: string | null = null;
    if (!input.proactiveEnabled) {
      reason = "Skipped because proactive customer messages are paused.";
    } else if (!policy[id]) {
      reason = "Skipped by your customer communication settings.";
    } else {
      reason = missingChannelReason(channel, input);
    }

    if (!reason && id === "reviewRequests" && !input.automaticReviewEnabled) {
      reason = "Skipped because a review was not requested for this job.";
    }

    if (
      !reason &&
      definition.schedule.kind === "before_start" &&
      timing.scheduledFor &&
      timing.scheduledFor.getTime() <= now.getTime()
    ) {
      reason = "Skipped because its send time has already passed.";
    }

    return {
      id,
      label: definition.label,
      description: definition.description,
      example: bodyOverride ?? definition.example,
      channel,
      timing: timing.timing,
      scheduledFor: timing.scheduledFor?.toISOString() ?? null,
      status: reason ? "skipped" : "upcoming",
      reason,
      phase: timing.phase,
      automationEnabled: policy[id],
      effectiveEnabled,
      customerOverride,
      bodyOverride,
      hasOutcome: false,
    };
  });
}
