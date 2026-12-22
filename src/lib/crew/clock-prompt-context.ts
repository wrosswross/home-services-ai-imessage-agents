import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";

export const CLOCK_PROMPTS_FACT = "job_day_clock_prompts";
export const SELECTED_JOB_DAY_FACT = "selected_job_day_id";
export const PENDING_CLOCK_CHOICES_FACT = "pending_clock_job_day_choices";

export const PENDING_EXECUTION_ACTIONS = [
  "clock_in",
  "pause",
  "resume",
  "issue",
  "complete",
] as const;

export type PendingExecutionAction = (typeof PENDING_EXECUTION_ACTIONS)[number];

export type ClockPromptRecord = {
  jobDayId: string;
  scheduledStartSnapshot: string;
  conversationId: string;
  messageId: string;
  externalMessageId: string | null;
  cancelledAt?: string | null;
};

export type SafeClockJobDayChoice = {
  jobDayId: string;
  startsAt: string;
  serviceLabel: string;
  customerFirstName: string;
};

export type PendingJobExecution = {
  action: PendingExecutionAction;
  choices: SafeClockJobDayChoice[];
  issue?: { reason: string; notes?: string };
};

export function parseClockPrompts(facts: Record<string, unknown>): ClockPromptRecord[] {
  const raw = facts[CLOCK_PROMPTS_FACT];
  if (!Array.isArray(raw)) return [];
  const out: ClockPromptRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.jobDayId !== "string" || !row.jobDayId) continue;
    if (typeof row.scheduledStartSnapshot !== "string") continue;
    if (typeof row.conversationId !== "string") continue;
    if (typeof row.messageId !== "string") continue;
    out.push({
      jobDayId: row.jobDayId,
      scheduledStartSnapshot: row.scheduledStartSnapshot,
      conversationId: row.conversationId,
      messageId: row.messageId,
      externalMessageId:
        typeof row.externalMessageId === "string" ? row.externalMessageId : null,
      cancelledAt: typeof row.cancelledAt === "string" ? row.cancelledAt : null,
    });
  }
  return out;
}

export function activeClockPrompts(records: ClockPromptRecord[]): ClockPromptRecord[] {
  return records.filter((row) => !row.cancelledAt);
}

function parseChoiceList(raw: unknown): SafeClockJobDayChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: SafeClockJobDayChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.jobDayId !== "string" || !row.jobDayId) continue;
    out.push({
      jobDayId: row.jobDayId,
      startsAt: typeof row.startsAt === "string" ? row.startsAt : "",
      serviceLabel: typeof row.serviceLabel === "string" ? row.serviceLabel : "Scheduled job",
      customerFirstName:
        typeof row.customerFirstName === "string" ? row.customerFirstName : "Customer",
    });
  }
  return out;
}

function parseIssuePayload(
  raw: unknown,
): { reason: string; notes?: string } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  if (typeof row.reason !== "string" || !row.reason.trim()) return undefined;
  return {
    reason: row.reason.trim(),
    notes: typeof row.notes === "string" && row.notes.trim() ? row.notes.trim() : undefined,
  };
}

export function parsePendingJobExecution(
  facts: Record<string, unknown>,
): PendingJobExecution | null {
  const raw = facts[PENDING_CLOCK_CHOICES_FACT];
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const choices = parseChoiceList(raw);
    return choices.length > 0 ? { action: "clock_in", choices } : null;
  }
  if (typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const action = row.action;
  if (
    typeof action !== "string" ||
    !PENDING_EXECUTION_ACTIONS.includes(action as PendingExecutionAction)
  ) {
    return null;
  }
  const choices = parseChoiceList(row.choices);
  if (choices.length === 0) return null;
  return {
    action: action as PendingExecutionAction,
    choices,
    issue: parseIssuePayload(row.issue),
  };
}

export function parsePendingClockChoices(
  facts: Record<string, unknown>,
): SafeClockJobDayChoice[] {
  return parsePendingJobExecution(facts)?.choices ?? [];
}

export async function recordClockPrompt(
  conversationId: string,
  record: ClockPromptRecord,
): Promise<void> {
  const facts = await loadCollectedFacts(conversationId);
  const existing = parseClockPrompts(facts).filter(
    (row) =>
      !(
        row.jobDayId === record.jobDayId &&
        row.scheduledStartSnapshot === record.scheduledStartSnapshot
      ),
  );
  await mergeCollectedFacts(conversationId, {
    [CLOCK_PROMPTS_FACT]: [...existing, record],
    [SELECTED_JOB_DAY_FACT]: record.jobDayId,
  });
}

export async function loadSelectedJobDayId(conversationId: string): Promise<string | null> {
  const facts = await loadCollectedFacts(conversationId);
  const selected = facts[SELECTED_JOB_DAY_FACT];
  return typeof selected === "string" && selected ? selected : null;
}

export async function storeSelectedJobDayId(
  conversationId: string,
  jobDayId: string,
): Promise<void> {
  await mergeCollectedFacts(conversationId, { [SELECTED_JOB_DAY_FACT]: jobDayId });
}

export async function storePendingJobExecution(
  conversationId: string,
  pending: PendingJobExecution,
): Promise<void> {
  await mergeCollectedFacts(conversationId, { [PENDING_CLOCK_CHOICES_FACT]: pending });
}

export async function storePendingClockChoices(
  conversationId: string,
  choices: SafeClockJobDayChoice[],
): Promise<void> {
  await storePendingJobExecution(conversationId, { action: "clock_in", choices });
}

export async function clearPendingClockChoices(conversationId: string): Promise<void> {
  await mergeCollectedFacts(conversationId, { [PENDING_CLOCK_CHOICES_FACT]: [] });
}

export function formatSafeJobDayChoices(choices: SafeClockJobDayChoice[]): string {
  const lines = choices.map((choice, index) => {
    const when = formatChoiceTime(choice.startsAt);
    return `${index + 1}. ${when} ${choice.serviceLabel} for ${choice.customerFirstName}`;
  });
  return (
    "Which job is this for? Reply with the number:\n" + lines.join("\n")
  );
}

function formatChoiceTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
}
