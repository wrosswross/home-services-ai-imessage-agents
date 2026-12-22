/**
 * Signed comms -> Village calls for crew pay, crew on jobs, and crew changes.
 *
 * Village owns public.crew_* and the payroll math (Crew > Payroll in the app,
 * and the Claude connector, read the same functions). Asking Village instead
 * of re-deriving owed/paid in SQL here keeps text, app and Claude on one set of
 * numbers, and keeps every public.* write on the app side.
 */

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export const CREW_PAY_WINDOWS = [
  "outstanding",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "last_30_days",
  "range",
] as const;
export type CrewPayWindowName = (typeof CREW_PAY_WINDOWS)[number];

export const CREW_PAYMENT_METHODS = [
  "cash",
  "venmo",
  "zelle",
  "payroll_app",
  "check",
  "other",
] as const;
export type CrewPaymentMethod = (typeof CREW_PAYMENT_METHODS)[number];

export type VillageCrewError = {
  ok: false;
  status: number;
  error: string;
  choices?: string[];
};

export type VillageCrewPay = {
  ok: true;
  text: string;
  totals: { owedCents: number; paidCents: number; waitingCents: number };
  notCountedCents: number;
  members: Array<{ name: string; owedCents: number; paidCents: number; waitingCents: number }>;
};

export type VillageCrewSchedule = {
  ok: true;
  text: string;
  jobCount: number;
  unstaffedCount: number;
};

export type VillageCrewChange =
  | { ok: true; stage: "preview"; summary: string; confirmCode: string }
  | { ok: true; stage: "applied"; summary: string };

function sharedSecret(): string | null {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

async function callVillageCrew(
  body: Record<string, unknown>,
): Promise<{ ok: true; json: Record<string, unknown> } | VillageCrewError> {
  const secret = sharedSecret();
  if (!secret) {
    return { ok: false, status: 503, error: "Village crew API is not configured" };
  }
  const rawBody = JSON.stringify(body);

  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}/api/internal/comms/crew`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildVillageBodyHmacHeaders(secret, rawBody),
      },
      body: rawBody,
      cache: "no-store",
    });
  } catch (err) {
    logger.warn("village_crew.unavailable", {
      op: body.op,
      err: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, status: 502, error: "Village crew API is unavailable" };
  }

  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    const choices = Array.isArray(json?.choices)
      ? json.choices.filter((c): c is string => typeof c === "string")
      : undefined;
    return {
      ok: false,
      status: response.status,
      error: typeof json?.error === "string" ? json.error : "Village could not do that",
      ...(choices ? { choices } : {}),
    };
  }
  return { ok: true, json };
}

/** What the owner owes their crew, per person and job, from Village payroll. */
export async function fetchVillageCrewPay(input: {
  providerProfileId: string;
  window: CrewPayWindowName;
  from?: string;
  to?: string;
  memberName?: string;
}): Promise<VillageCrewPay | VillageCrewError> {
  const res = await callVillageCrew({
    op: "pay",
    providerProfileId: input.providerProfileId,
    window: input.window,
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
    ...(input.memberName ? { memberName: input.memberName } : {}),
  });
  if (!res.ok) return res;
  if (typeof res.json.text !== "string") {
    return { ok: false, status: 502, error: "Village returned an unexpected answer" };
  }
  return { ok: true, ...(res.json as Omit<VillageCrewPay, "ok">) };
}

/** Upcoming jobs and who is on each, from Village. */
export async function fetchVillageCrewSchedule(input: {
  providerProfileId: string;
  days?: number;
  memberName?: string;
}): Promise<VillageCrewSchedule | VillageCrewError> {
  const res = await callVillageCrew({
    op: "schedule",
    providerProfileId: input.providerProfileId,
    ...(input.days ? { days: input.days } : {}),
    ...(input.memberName ? { memberName: input.memberName } : {}),
  });
  if (!res.ok) return res;
  if (typeof res.json.text !== "string") {
    return { ok: false, status: 502, error: "Village returned an unexpected answer" };
  }
  return { ok: true, ...(res.json as Omit<VillageCrewSchedule, "ok">) };
}

/** Preview, or apply with the preview's confirm code, a crew change in Village. */
export async function requestVillageCrewChange(input: {
  providerProfileId: string;
  stage: "preview" | "apply";
  action: "mark_paid" | "assign" | "unassign";
  memberName: string;
  customerName?: string;
  date?: string;
  paymentMethod?: CrewPaymentMethod;
  includeWaitingApproval?: boolean;
  confirmCode?: string;
}): Promise<VillageCrewChange | VillageCrewError> {
  const res = await callVillageCrew({
    op: "change",
    providerProfileId: input.providerProfileId,
    stage: input.stage,
    action: input.action,
    memberName: input.memberName,
    ...(input.customerName ? { customerName: input.customerName } : {}),
    ...(input.date ? { date: input.date } : {}),
    ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
    ...(input.includeWaitingApproval ? { includeWaitingApproval: true } : {}),
    ...(input.confirmCode ? { confirmCode: input.confirmCode } : {}),
  });
  if (!res.ok) return res;
  const { stage, summary, confirmCode } = res.json;
  if (stage === "preview" && typeof summary === "string" && typeof confirmCode === "string") {
    return { ok: true, stage, summary, confirmCode };
  }
  if (stage === "applied" && typeof summary === "string") {
    return { ok: true, stage, summary };
  }
  return { ok: false, status: 502, error: "Village returned an unexpected answer" };
}
