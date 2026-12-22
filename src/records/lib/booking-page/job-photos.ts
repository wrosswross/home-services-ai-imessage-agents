import "server-only";

import { prisma } from "@/records/lib/prisma";
import { normalizeUploadImage } from "@/records/lib/images/normalize-upload-image";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import { getSiteUrl } from "@/records/lib/site-url";
import {
  PORTFOLIO_PROJECT_DESCRIPTION_MAX,
  PORTFOLIO_PROJECT_NAME_MAX,
} from "@/records/lib/validations/portfolio";
import { PHOTO_EXT, validatePhotoBytes } from "./logo";

// Put job photos an owner texted Vinny on their booking page as a portfolio
// project. Same storage and record as the app's own uploader
// (POST /api/uploads?purpose=portfolio, then POST /api/portfolio): the private
// `portfolio` bucket, key `<userId>/<time>-<name>`, a long-lived signed URL in
// portfolio_projects.before_photo_url / after_photo_url that resolvePhotoUrl
// re-signs on read, and a public, active before_after project.

export const JOB_PHOTOS_BUCKET = "portfolio";
/** Smaller than this looks broken in the 340px portfolio card. */
const MIN_SIDE_PX = 200;
const SIGNED_URL_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;

const HEIC_MESSAGE =
  "That photo is in iPhone HEIC format, which Village can't open. Send it again as a JPG or PNG, or send a screenshot of it.";
const TOO_SMALL = "That photo is too small to show on the page. Send a bigger one.";
const SAVE_FAILED = "Village couldn't save those photos. Try again in a minute.";

export type JobPhotoSlot = "before" | "after";

export type JobPhotoInput = { bytes: Uint8Array; fileName?: string | null };

export type AddJobPhotosResult =
  | {
      ok: true;
      projectId: string;
      /** Title shown on the portfolio card. */
      name: string;
      /** Which sides of the project hold a photo. */
      photos: JobPhotoSlot[];
      /** False when the booking page is not published yet, so nobody can see it. */
      published: boolean;
      bookingPageUrl: string | null;
    }
  | { ok: false; error: string; status: number };

const fail = (error: string, status = 400): AddJobPhotosResult => ({ ok: false, error, status });

const cleanCaption = (caption: string | null | undefined) =>
  (caption ?? "").replace(/\s+/g, " ").trim();

/**
 * The card title and optional description. A short caption is the title; a
 * long one becomes the description under a plain title.
 */
export function jobPhotosTitle(
  caption: string | null | undefined,
  slots: JobPhotoSlot[],
): { name: string; description: string | null } {
  const text = cleanCaption(caption);
  const fallback = slots.length === 2 ? "Before and after" : "Recent job";
  if (!text) return { name: fallback, description: null };
  if (text.length <= PORTFOLIO_PROJECT_NAME_MAX) return { name: text, description: null };
  return { name: fallback, description: text.slice(0, PORTFOLIO_PROJECT_DESCRIPTION_MAX) };
}

/** True while a project saved earlier is still this provider's and not removed. */
export async function jobPhotosProjectIsLive(
  providerProfileId: string,
  projectId: string,
): Promise<boolean> {
  const project = await prisma.portfolioProject.findFirst({
    where: { id: projectId, providerProfileId, isActive: true },
    select: { id: true },
  });
  return project !== null;
}

export async function addJobPhotosFromBytes(input: {
  providerProfileId: string;
  before?: JobPhotoInput | null;
  after?: JobPhotoInput | null;
  caption?: string | null;
}): Promise<AddJobPhotosResult> {
  const given: Array<{ slot: JobPhotoSlot; photo: JobPhotoInput }> = [];
  if (input.before) given.push({ slot: "before", photo: input.before });
  if (input.after) given.push({ slot: "after", photo: input.after });
  if (given.length === 0) return fail("Send at least one photo.");

  const profile = await prisma.providerProfile.findUnique({
    where: { id: input.providerProfileId },
    select: { userId: true, slug: true, storefrontEnabled: true },
  });
  if (!profile) return fail("Village could not find your business profile.", 404);

  // Check and re-encode every photo before anything is stored, so a bad second
  // photo never leaves the first one orphaned in the bucket.
  const ready: Array<{ slot: JobPhotoSlot; key: string; mime: string; body: Uint8Array }> = [];
  const stamp = Date.now();
  for (const { slot, photo } of given) {
    const checked = await validatePhotoBytes(photo.bytes, {
      minSidePx: MIN_SIDE_PX,
      tooSmall: TOO_SMALL,
      heic: HEIC_MESSAGE,
    });
    if (!checked.ok) {
      return fail(given.length === 2 ? `The ${slot} photo: ${checked.error}` : checked.error);
    }
    // Strict: if re-encoding fails, refuse instead of publishing the original
    // bytes with their EXIF (GPS of the customer's home).
    let body: Uint8Array;
    try {
      body = await normalizeUploadImage(photo.bytes, checked.mime, { strict: true });
    } catch {
      return fail("That photo didn't open. Try sending it again.");
    }
    const base = (photo.fileName ?? "photo")
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[^a-zA-Z0-9_-]/g, "_");
    ready.push({
      slot,
      mime: checked.mime,
      body,
      key: `${profile.userId}/${stamp}-${slot}-${base.slice(0, 60) || "photo"}.${PHOTO_EXT[checked.mime]}`,
    });
  }

  const storage = getSupabaseAdminClient().storage.from(JOB_PHOTOS_BUCKET);
  const uploadedKeys: string[] = [];
  // Best effort: a failed save should not leave files nothing points at.
  const discard = async () => {
    if (uploadedKeys.length === 0) return;
    await storage.remove(uploadedKeys).catch(() => undefined);
  };

  const urls: Partial<Record<JobPhotoSlot, string>> = {};
  for (const item of ready) {
    const { error: uploadError } = await storage.upload(item.key, item.body, {
      contentType: item.mime,
      upsert: false,
    });
    if (uploadError) {
      console.error("[booking-page/job-photos] upload failed", { message: uploadError.message });
      await discard();
      return fail(SAVE_FAILED, 502);
    }
    uploadedKeys.push(item.key);
    const { data: signed, error: signError } = await storage.createSignedUrl(
      item.key,
      SIGNED_URL_TTL_SECONDS,
    );
    if (signError || !signed?.signedUrl) {
      console.error("[booking-page/job-photos] sign failed", { message: signError?.message });
      await discard();
      return fail(SAVE_FAILED, 502);
    }
    urls[item.slot] = signed.signedUrl;
  }

  const slots = ready.map((item) => item.slot);
  const { name, description } = jobPhotosTitle(input.caption, slots);
  let projectId: string;
  try {
    const project = await prisma.portfolioProject.create({
      data: {
        providerProfileId: input.providerProfileId,
        name,
        description,
        mediaKind: "before_after",
        beforePhotoUrl: urls.before ?? null,
        afterPhotoUrl: urls.after ?? null,
        isPublic: true,
      },
      select: { id: true },
    });
    projectId = project.id;
  } catch (err) {
    console.error("[booking-page/job-photos] create failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    await discard();
    return fail(SAVE_FAILED, 502);
  }

  return {
    ok: true,
    projectId,
    name,
    photos: slots,
    published: profile.storefrontEnabled,
    bookingPageUrl: profile.slug ? `${getSiteUrl().replace(/\/+$/, "")}/s/${profile.slug}` : null,
  };
}

/**
 * Take a before/after card off the booking page (corrections track). Hidden,
 * not deleted, the same as the app's own remove, so it can come back. Used by
 * the dashboard and by Vinny ("take that photo down").
 */
export async function removeJobPhotos(
  providerProfileId: string,
  projectId: string,
): Promise<{ ok: true; removed: boolean; name: string } | { ok: false; status: 404; error: string }> {
  const project = await prisma.portfolioProject.findFirst({
    where: { id: projectId, providerProfileId },
    select: { id: true, isActive: true, name: true },
  });
  if (!project) return { ok: false, status: 404, error: "Project not found" };
  if (!project.isActive) return { ok: true, removed: false, name: project.name };
  await prisma.portfolioProject.update({ where: { id: project.id }, data: { isActive: false } });
  return { ok: true, removed: true, name: project.name };
}
