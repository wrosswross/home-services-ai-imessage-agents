// Signed comms -> Village calls for booking page setup over text. Village owns
// public.provider_profiles / provider_services / provider_service_locations and
// the private photo bucket, so the messaging side never writes them itself: it signs
// the whole body (provider id included) with the body HMAC and Village runs the
// same rules its Claude connector uses.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export type BookingPageItem = "logo" | "services" | "area" | "hours" | "headline" | "description";

export type BookingPageStatus = {
  bookingPageUrl: string | null;
  published: boolean;
  items: Array<{ item: BookingPageItem; label: string; done: boolean; detail: string }>;
  missing: BookingPageItem[];
};

export type BookingPageChangeKind = "services" | "area" | "text" | "hours";

export type BookingPagePlan = {
  ok: true;
  noChange: boolean;
  lines: string[];
  /** Village's signed token for exactly this preview; null when nothing changes. */
  confirmToken: string | null;
  /** When the preview was issued, epoch ms. */
  issuedAt: number | null;
};

export type BookingPageApplied = {
  ok: true;
  applied: boolean;
  noChange: boolean;
  lines: string[];
};

export type SetLogoResponse =
  | { ok: true; applied: true; replaced: boolean }
  | { ok: true; applied: false; needsConfirm: true };

export type JobPhotoSlot = "before" | "after";

export type AddJobPhotosResponse = {
  ok: true;
  projectId: string;
  /** Title shown on the portfolio card. */
  name: string;
  photos: JobPhotoSlot[];
  /** False when the booking page is not published, so no customer can see it yet. */
  published: boolean;
  bookingPageUrl: string | null;
};

export type VillageCallError = { ok: false; status: number; error: string };

const NOT_CONFIGURED: VillageCallError = {
  ok: false,
  status: 503,
  error: "Village booking page API is not configured",
};

function config(): { base: string; secret: string } | null {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) return null;
  return { base: villageOwnerBaseUrl(), secret };
}

/** Signed POST to a Village internal route. Errors come back as VillageCallError. */
export async function postToVillage<T>(path: string, body: Record<string, unknown>): Promise<T | VillageCallError> {
  const cfg = config();
  if (!cfg) {
    // Error level: this is a deploy problem no provider can fix, and it used
    // to fail without a log line.
    logger.error("village_booking_page.not_configured", { path, missing: "COMMS_INTERNAL_SECRET" });
    return NOT_CONFIGURED;
  }
  const rawBody = JSON.stringify(body);
  let response: Response;
  try {
    response = await fetch(`${cfg.base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildVillageBodyHmacHeaders(cfg.secret, rawBody),
      },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    logger.warn("village_booking_page.unreachable", { path, err: String(err) });
    return { ok: false, status: 502, error: "Village is not answering right now" };
  }
  const json = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!response.ok || !json) {
    if (response.status === 401 || response.status === 403 || response.status === 503) {
      // Village refused the signed call itself (secret mismatch or Village
      // missing its copy of COMMS_INTERNAL_SECRET), not the provider.
      logger.error("village_booking_page.rejected", { path, status: response.status });
    }
    return {
      ok: false,
      status: response.status,
      error:
        json && typeof json.error === "string" ? json.error : "Village could not do that right now",
    };
  }
  return json;
}

export function isVillageCallError(value: unknown): value is VillageCallError {
  return (
    typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false
  );
}

/** What is set and missing on the booking page. Reads only. */
export async function fetchBookingPageStatus(
  providerProfileId: string,
): Promise<BookingPageStatus | VillageCallError> {
  return postToVillage<BookingPageStatus>("/api/internal/comms/booking-page", {
    providerProfileId,
    action: "status",
  });
}

const readLines = (lines: unknown): string[] =>
  Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string") : [];

/** Preview a change. Writes nothing; returns the token a save needs. */
export async function planBookingPageChange(input: {
  providerProfileId: string;
  kind: BookingPageChangeKind;
  input: unknown;
}): Promise<BookingPagePlan | VillageCallError> {
  const res = await postToVillage<{
    noChange?: unknown;
    lines?: unknown;
    confirmToken?: unknown;
    issuedAt?: unknown;
  }>("/api/internal/comms/booking-page", {
    providerProfileId: input.providerProfileId,
    action: "plan",
    kind: input.kind,
    input: input.input,
  });
  if (isVillageCallError(res)) return res;
  const issuedAt = typeof res.issuedAt === "string" ? Date.parse(res.issuedAt) : NaN;
  return {
    ok: true,
    noChange: res.noChange === true,
    lines: readLines(res.lines),
    confirmToken: typeof res.confirmToken === "string" ? res.confirmToken : null,
    issuedAt: Number.isFinite(issuedAt) ? issuedAt : null,
  };
}

/** Save a previewed change. Village refuses without that preview's token. */
export async function applyBookingPageChange(input: {
  providerProfileId: string;
  confirmToken: string;
}): Promise<BookingPageApplied | VillageCallError> {
  const res = await postToVillage<{ applied?: unknown; noChange?: unknown; lines?: unknown }>(
    "/api/internal/comms/booking-page",
    {
      providerProfileId: input.providerProfileId,
      action: "apply",
      confirmToken: input.confirmToken,
    },
  );
  if (isVillageCallError(res)) return res;
  return {
    ok: true,
    applied: res.applied === true,
    noChange: res.noChange === true,
    lines: readLines(res.lines),
  };
}

/** Upload logo bytes. Without `replace`, Village asks first when a logo exists. */
export async function uploadBookingPageLogo(input: {
  providerProfileId: string;
  base64: string;
  fileName: string;
  replace: boolean;
}): Promise<SetLogoResponse | VillageCallError> {
  return postToVillage<SetLogoResponse>("/api/internal/comms/profile-photo", input);
}

type JobPhotoUpload = { base64: string; fileName: string };

/**
 * Add job photos to the portfolio on the booking page: a before and after, or
 * one photo. `idempotencyKey` names these exact photos, so asking twice
 * returns the first result instead of adding a second card.
 */
export async function addBookingPageJobPhotos(input: {
  providerProfileId: string;
  before: JobPhotoUpload | null;
  after: JobPhotoUpload | null;
  caption: string | null;
  idempotencyKey: string;
}): Promise<AddJobPhotosResponse | VillageCallError> {
  return postToVillage<AddJobPhotosResponse>("/api/internal/comms/job-photos", input);
}
