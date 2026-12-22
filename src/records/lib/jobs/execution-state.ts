export type ExecutionAction = "clock_in" | "pause" | "resume" | "issue" | "complete";
export type ExecutionActorKind = "owner" | "crew";
export type SessionStatus = "running" | "paused" | "completed";
export type JobDayExecutionStatus = "scheduled" | "active" | "paused" | "completed";

export type ExecutionSessionSnapshot = {
  id: string;
  actorKind: ExecutionActorKind;
  actorId: string;
  status: SessionStatus;
  accumulatedActiveMs: number;
  runningStartedAt: Date | null;
  startedAt: Date;
};

export type JobDayTimerSnapshot = {
  activeMs: number;
  runningStartedAt: Date | null;
  firstStartedAt: Date | null;
  status: JobDayExecutionStatus;
};

export type TransitionErrorCode =
  | "clock_disabled"
  | "illegal_transition"
  | "already_completed"
  | "assignees_still_open";

export class ExecutionTransitionError extends Error {
  readonly code: TransitionErrorCode;
  readonly messageKey: string;

  constructor(code: TransitionErrorCode, message: string, messageKey: string) {
    super(message);
    this.name = "ExecutionTransitionError";
    this.code = code;
    this.messageKey = messageKey;
  }
}

/** Clock-in/pause/resume/complete require effective clocking. Issue does not. */
export function isClockExecutionAction(action: ExecutionAction): boolean {
  return (
    action === "clock_in" || action === "pause" || action === "resume" || action === "complete"
  );
}

export function actorKey(kind: ExecutionActorKind, actorId: string): string {
  return `${kind}:${actorId}`;
}

export function sessionActorKey(
  session: Pick<ExecutionSessionSnapshot, "actorKind" | "actorId">,
): string {
  return actorKey(session.actorKind, session.actorId);
}

function elapsedMs(from: Date, now: Date): number {
  return Math.max(0, now.getTime() - from.getTime());
}

function freezeRunning(session: ExecutionSessionSnapshot, now: Date): ExecutionSessionSnapshot {
  if (session.status !== "running" || !session.runningStartedAt) {
    return { ...session, runningStartedAt: null };
  }
  return {
    ...session,
    accumulatedActiveMs: session.accumulatedActiveMs + elapsedMs(session.runningStartedAt, now),
    runningStartedAt: null,
  };
}

function anyoneRunning(sessions: ExecutionSessionSnapshot[]): boolean {
  return sessions.some((session) => session.status === "running");
}

/**
 * Advance the JobDay wall-clock. Concurrent running sessions share one timer:
 * start when the first participant runs, freeze when the last one stops.
 */
export function nextJobDayTimer(
  previous: JobDayTimerSnapshot,
  sessions: ExecutionSessionSnapshot[],
  now: Date,
  completed: boolean,
): JobDayTimerSnapshot {
  const firstStartedAt =
    previous.firstStartedAt ??
    sessions.reduce<Date | null>((earliest, session) => {
      if (!earliest || session.startedAt.getTime() < earliest.getTime()) return session.startedAt;
      return earliest;
    }, null);

  if (completed) {
    let activeMs = previous.activeMs;
    if (previous.runningStartedAt) {
      activeMs += elapsedMs(previous.runningStartedAt, now);
    }
    return {
      status: "completed",
      activeMs,
      runningStartedAt: null,
      firstStartedAt,
    };
  }

  const running = anyoneRunning(sessions);
  if (running) {
    return {
      status: "active",
      activeMs: previous.activeMs,
      runningStartedAt: previous.runningStartedAt ?? now,
      firstStartedAt,
    };
  }

  let activeMs = previous.activeMs;
  if (previous.runningStartedAt) {
    activeMs += elapsedMs(previous.runningStartedAt, now);
  }

  if (firstStartedAt) {
    return {
      status: "paused",
      activeMs,
      runningStartedAt: null,
      firstStartedAt,
    };
  }

  return {
    status: "scheduled",
    activeMs: 0,
    runningStartedAt: null,
    firstStartedAt: null,
  };
}

export function liveWallClockMs(timer: JobDayTimerSnapshot, now: Date): number {
  if (!timer.runningStartedAt) return timer.activeMs;
  return timer.activeMs + elapsedMs(timer.runningStartedAt, now);
}

export type ApplyExecutionResult = {
  sessions: ExecutionSessionSnapshot[];
  jobDay: JobDayTimerSnapshot;
  touchedSessionId: string | null;
  openIssue: boolean;
  completedJobDay: boolean;
};

function requireClock(clockEnabled: boolean): void {
  if (!clockEnabled) {
    throw new ExecutionTransitionError(
      "clock_disabled",
      "Job clocking is not enabled for this job.",
      "ApiErrors.jobs.clockDisabled",
    );
  }
}

function illegal(): never {
  throw new ExecutionTransitionError(
    "illegal_transition",
    "That action is not allowed in the current job state.",
    "ApiErrors.jobs.illegalTransition",
  );
}

/**
 * Pure session + JobDay transition. Persistence maps this onto Prisma rows.
 */
export function applyExecutionAction(input: {
  action: ExecutionAction;
  clockEnabled: boolean;
  actorKind: ExecutionActorKind;
  actorId: string;
  actorIsProvider: boolean;
  sessions: ExecutionSessionSnapshot[];
  currentAssigneeKeys: string[];
  previous: JobDayTimerSnapshot;
  now: Date;
}): ApplyExecutionResult {
  if (input.previous.status === "completed" && input.action !== "issue") {
    throw new ExecutionTransitionError(
      "already_completed",
      "This job day is already completed.",
      "ApiErrors.jobs.alreadyCompleted",
    );
  }

  const clockOnly =
    input.action === "clock_in" || input.action === "pause" || input.action === "resume";
  if (clockOnly) requireClock(input.clockEnabled);
  // Crew complete is a clock action. Clock-off JobDays stay on booking-status
  // complete so one member cannot close a shared day or invent a labor session.
  if (input.action === "complete" && !input.actorIsProvider) {
    requireClock(input.clockEnabled);
  }

  const key = actorKey(input.actorKind, input.actorId);
  const sessions = input.sessions.map((session) => ({ ...session }));
  const existing = sessions.find((session) => sessionActorKey(session) === key);
  let touchedSessionId = existing?.id ?? null;
  let openIssue = false;
  let completedJobDay = input.previous.status === "completed";

  switch (input.action) {
    case "clock_in": {
      if (existing?.status === "running") break;
      if (existing?.status === "completed") illegal();
      if (existing?.status === "paused") {
        existing.status = "running";
        existing.runningStartedAt = input.now;
        touchedSessionId = existing.id;
        break;
      }
      const created: ExecutionSessionSnapshot = {
        id: "pending",
        actorKind: input.actorKind,
        actorId: input.actorId,
        status: "running",
        accumulatedActiveMs: 0,
        runningStartedAt: input.now,
        startedAt: input.now,
      };
      sessions.push(created);
      touchedSessionId = created.id;
      break;
    }
    case "resume": {
      if (!existing || existing.status !== "paused") illegal();
      existing.status = "running";
      existing.runningStartedAt = input.now;
      break;
    }
    case "pause": {
      if (!existing || existing.status !== "running") illegal();
      const frozen = freezeRunning(existing, input.now);
      existing.status = "paused";
      existing.accumulatedActiveMs = frozen.accumulatedActiveMs;
      existing.runningStartedAt = null;
      break;
    }
    case "issue": {
      openIssue = true;
      break;
    }
    case "complete": {
      if (existing && existing.status !== "completed") {
        const frozen = freezeRunning(existing, input.now);
        existing.status = "completed";
        existing.accumulatedActiveMs = frozen.accumulatedActiveMs;
        existing.runningStartedAt = null;
      } else if (!existing && !input.actorIsProvider) {
        illegal();
      }

      const openAssignees = input.currentAssigneeKeys.filter((assigneeKey) => {
        const session = sessions.find((row) => sessionActorKey(row) === assigneeKey);
        return !session || session.status !== "completed";
      });

      if (input.actorIsProvider) {
        completedJobDay = true;
        for (const session of sessions) {
          if (session.status === "completed") continue;
          if (!input.currentAssigneeKeys.includes(sessionActorKey(session))) continue;
          const frozen = freezeRunning(session, input.now);
          session.status = "completed";
          session.accumulatedActiveMs = frozen.accumulatedActiveMs;
          session.runningStartedAt = null;
        }
      } else if (openAssignees.length === 0) {
        // Last current assignee finished. Removed assignments do not block this.
        completedJobDay = true;
      }
      // Other current assignees still open: this member's session is already
      // completed above. JobDay stays active or paused via nextJobDayTimer.
      break;
    }
    default: {
      const _never: never = input.action;
      throw new ExecutionTransitionError(
        "illegal_transition",
        `Unsupported action: ${_never}`,
        "ApiErrors.jobs.illegalTransition",
      );
    }
  }

  const jobDay = nextJobDayTimer(input.previous, sessions, input.now, completedJobDay);
  return { sessions, jobDay, touchedSessionId, openIssue, completedJobDay };
}

export function crewJobStatusFromExecution(
  status: JobDayExecutionStatus,
): "not_started" | "in_progress" | "completed" {
  if (status === "completed") return "completed";
  if (status === "scheduled") return "not_started";
  return "in_progress";
}
