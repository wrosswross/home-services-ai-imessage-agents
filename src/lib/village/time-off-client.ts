// Signed comms -> Village calls for time off (a day off, a vacation). Village
// owns public.availability_overrides and the booking page that reads it, so
// comms never writes those rows itself: it signs the whole body (provider id
// included) and Village blocks or reopens the dates.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import type { VillageCallError } from "@/lib/village/booking-page-client";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

const PATH = "/api/internal/comms/time-off";

/** Consecutive days off. Dates are the provider's own calendar, YYYY-MM-DD. */
export type TimeOffRange = { startDate: string; endDate: string; days: number };

export type TimeOffList = {
  ok: true;
  /** Today's date where the provider is. */
  today: string;
  timeOff: TimeOffRange[];
};

export type TimeOffAdded = {
  ok: true;
  applied: boolean;
  startDate: string;
  endDate: string;
  days: number;
  /** Days in the range that were already off. */
  alreadyOff: number;
  /** Jobs already on the calendar in the range. Time off does not move them. */
  jobsBooked: Array<{ date: string; jobs: number }>;
  /** One-off open dates set in the app; the page still offers these. */
  stillOpenDates: string[];
};

export type TimeOffRemoved = {
  ok: true;
  applied: boolean;
  startDate: string;
  endDate: string;
  removed: TimeOffRange[];
  removedDays: number;
};

export type TimeOffDates = { startDate: string; endDate?: string | null };

async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | VillageCallError> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("village_time_off.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return { ok: false, status: 503, error: "Village time off API is not configured" };
  }
  const rawBody = JSON.stringify(body);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    logger.warn("village_time_off.unreachable", { err: String(err) });
    return { ok: false, status: 502, error: "Village is not answering right now" };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    if (response.status === 401 || response.status === 403 || response.status === 503) {
      // Village refused the signed call itself, not the provider's request.
      logger.error("village_time_off.rejected", { status: response.status });
    }
    return {
      ok: false,
      // A 2xx with no JSON body is still a failure; never report it as saved.
      status: response.ok ? 502 : response.status,
      error: json && typeof json.error === "string" ? json.error : "Village could not do that right now",
    };
  }
  return json;
}

const isError = (value: Record<string, unknown> | VillageCallError): value is VillageCallError =>
  (value as { ok?: unknown }).ok === false;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const dateList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((d): d is string => typeof d === "string" && DATE.test(d)) : [];

function ranges(v: unknown): TimeOffRange[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r) => {
    const row = r as Record<string, unknown> | null;
    const startDate = str(row?.startDate);
    const endDate = str(row?.endDate);
    if (!DATE.test(startDate) || !DATE.test(endDate)) return [];
    return [{ startDate, endDate, days: num(row?.days) || 1 }];
  });
}

const BAD_REPLY: VillageCallError = {
  ok: false,
  status: 502,
  error: "Village sent back something unexpected",
};

/** Upcoming time off, from today where the provider is. Reads only. */
export async function fetchTimeOff(providerProfileId: string): Promise<TimeOffList | VillageCallError> {
  const res = await post({ providerProfileId, action: "list" });
  if (isError(res)) return res;
  if (!Array.isArray(res.timeOff)) return BAD_REPLY;
  return { ok: true, today: str(res.today), timeOff: ranges(res.timeOff) };
}

/** Block one day or a range (both ends included). dryRun writes nothing. */
export async function addTimeOff(
  input: { providerProfileId: string; dryRun: boolean } & TimeOffDates,
): Promise<TimeOffAdded | VillageCallError> {
  const res = await post({
    providerProfileId: input.providerProfileId,
    action: "add",
    startDate: input.startDate,
    endDate: input.endDate ?? input.startDate,
    dryRun: input.dryRun,
  });
  if (isError(res)) return res;
  // Never trust a save Village did not say it made.
  if (typeof res.applied !== "boolean" || !DATE.test(str(res.startDate))) return BAD_REPLY;
  return {
    ok: true,
    applied: res.applied,
    startDate: str(res.startDate),
    endDate: DATE.test(str(res.endDate)) ? str(res.endDate) : str(res.startDate),
    days: num(res.days) || 1,
    alreadyOff: num(res.alreadyOff),
    jobsBooked: Array.isArray(res.jobsBooked)
      ? res.jobsBooked.flatMap((j) => {
          const row = j as Record<string, unknown> | null;
          const date = str(row?.date);
          return DATE.test(date) ? [{ date, jobs: num(row?.jobs) || 1 }] : [];
        })
      : [],
    stillOpenDates: dateList(res.stillOpenDates),
  };
}

/** Reopen one day or a range. Only time off is cleared. dryRun writes nothing. */
export async function removeTimeOff(
  input: { providerProfileId: string; dryRun: boolean } & TimeOffDates,
): Promise<TimeOffRemoved | VillageCallError> {
  const res = await post({
    providerProfileId: input.providerProfileId,
    action: "remove",
    startDate: input.startDate,
    endDate: input.endDate ?? input.startDate,
    dryRun: input.dryRun,
  });
  if (isError(res)) return res;
  if (typeof res.applied !== "boolean" || !Array.isArray(res.removed)) return BAD_REPLY;
  const removed = ranges(res.removed);
  return {
    ok: true,
    applied: res.applied,
    startDate: str(res.startDate) || input.startDate,
    endDate: str(res.endDate) || input.endDate || input.startDate,
    removed,
    removedDays: num(res.removedDays) || removed.reduce((sum, r) => sum + r.days, 0),
  };
}
