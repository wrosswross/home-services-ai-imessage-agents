import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import type { SafeClockJobDayChoice } from "@/lib/crew/clock-prompt-context";

export type CrewExecutionAction = "clock_in" | "pause" | "resume" | "issue" | "complete";

export type VillageExecutionSuccess = {
  ok: true;
  jobDayId: string;
  bookingId: string;
  executionStatus: string;
  replayed: boolean;
};

export type VillageExecutionAmbiguous = {
  ok: false;
  status: 409;
  error: "ambiguous";
  choices: SafeClockJobDayChoice[];
};

export type VillageExecutionCallError = {
  ok: false;
  status: number;
  error: string;
};

export type VillageExecutionResult =
  | VillageExecutionSuccess
  | VillageExecutionAmbiguous
  | VillageExecutionCallError;

function villageAppBaseUrl(): string | null {
  const raw = env.VILLAGE_APP_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

function sharedSecret(): string | null {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

function notConfigured(): VillageExecutionCallError {
  return { ok: false, status: 503, error: "Village execution API is not configured" };
}

export async function applyVillageCrewExecution(input: {
  providerProfileId: string;
  actorId: string;
  senderPhoneE164: string;
  action: CrewExecutionAction;
  idempotencyKey: string;
  jobDayId?: string;
  issue?: { reason: string; notes?: string };
}): Promise<VillageExecutionResult> {
  const secret = sharedSecret();
  const base = villageAppBaseUrl();
  if (!secret || !base) return notConfigured();

  const rawBody = JSON.stringify({
    providerProfileId: input.providerProfileId,
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    senderPhoneE164: input.senderPhoneE164,
    action: input.action,
    ...(input.jobDayId ? { jobDayId: input.jobDayId } : {}),
    ...(input.issue ? { issue: input.issue } : {}),
  });

  let response: Response;
  try {
    response = await fetch(`${base}/api/internal/comms/job-execution`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildVillageBodyHmacHeaders(secret, rawBody),
      },
      body: rawBody,
      cache: "no-store",
    });
  } catch (err) {
    logger.warn("village_execution.unavailable", {
      action: input.action,
      err: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, status: 502, error: "Village execution API is unavailable" };
  }

  const json = (await response.json().catch(() => null)) as
    | {
        jobDayId?: string;
        bookingId?: string;
        executionStatus?: string;
        replayed?: boolean;
        error?: string;
        choices?: SafeClockJobDayChoice[];
      }
    | null;

  if (response.status === 409 && Array.isArray(json?.choices)) {
    return {
      ok: false,
      status: 409,
      error: "ambiguous",
      choices: json.choices.filter(
        (choice) =>
          typeof choice.jobDayId === "string" &&
          typeof choice.startsAt === "string" &&
          typeof choice.serviceLabel === "string" &&
          typeof choice.customerFirstName === "string",
      ),
    };
  }

  if (!response.ok || !json?.jobDayId || !json.bookingId) {
    return {
      ok: false,
      status: response.status,
      error:
        json && typeof json.error === "string"
          ? json.error
          : "Village could not apply the job action",
    };
  }

  return {
    ok: true,
    jobDayId: json.jobDayId,
    bookingId: json.bookingId,
    executionStatus: json.executionStatus ?? "active",
    replayed: json.replayed === true,
  };
}

export function isVillageExecutionAmbiguous(
  value: VillageExecutionResult,
): value is VillageExecutionAmbiguous {
  return value.ok === false && value.error === "ambiguous";
}
