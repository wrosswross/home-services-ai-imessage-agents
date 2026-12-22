// Best-effort: when crew texts image MMS on crew_dm / team_group, attach each
// image to the sender's active CrewDispatch via Village's internal API.
// Respects schema ownership (Village writes public.crew_dispatch_photos).

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import * as providerData from "@/lib/provider/provider-data";
import {
  dispatchPhotoFileNameFromUrl,
  isAllowedDispatchPhotoMimeType,
  uploadCrewDispatchPhoto,
} from "@/lib/crew/dispatch-photo-storage";

export type InboundAttachmentMeta = {
  url: string;
  mimeType: string;
  sizeBytes: number;
};

export type AttachInboundCrewPhotosArgs = {
  tenantId: string;
  actorId: string;
  conversationId: string;
  mode: "crew_dm" | "team_group";
  role: string;
  attachments: InboundAttachmentMeta[];
};

/**
 * Resolve which public.crew_dispatches row should receive photos for this
 * inbound. Prefer booking-scoped team_group.jobId; fall back to the soonest
 * open dispatch for the sender (crew_dm / unscoped team_group).
 */
export async function resolveDispatchIdForCrewPhotos(params: {
  tenantId: string;
  actorId: string;
  conversationId: string;
  mode: "crew_dm" | "team_group";
}): Promise<string | null> {
  const { tenantId, actorId, conversationId, mode } = params;

  if (mode === "team_group") {
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { jobId: true },
    });
    const bookingId = conv?.jobId ?? null;
    if (bookingId) {
      const crewMemberId = await providerData.resolvePublicCrewMemberId(
        tenantId,
        actorId,
      );
      if (!crewMemberId) {
        logger.info("attach_crew_photos.no_crew_member", {
          tenantId,
          actorId,
          conversationId,
        });
        return null;
      }

      const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT d.id
        FROM public.crew_dispatches d
        WHERE d.provider_profile_id = ${tenantId}::uuid
          AND d.crew_member_id = ${crewMemberId}::uuid
          AND d.booking_id = ${bookingId}::uuid
        ORDER BY d.scheduled_at ASC
        LIMIT 1
      `);
      if (rows[0]?.id) return rows[0].id;

      logger.info("attach_crew_photos.no_booking_dispatch", {
        tenantId,
        actorId,
        bookingId,
      });
      // Fall through to soonest-open dispatch for this member.
    }
  }

  const next = await providerData.getCrewNextActiveBooking(tenantId, actorId);
  if (next.status === "booking" || next.status === "dispatch_only") {
    return next.dispatchId;
  }
  if (next.status === "ambiguous") {
    logger.info("attach_crew_photos.ambiguous_dispatch", {
      tenantId,
      actorId,
      optionCount: next.options.length,
    });
    return null;
  }
  logger.info("attach_crew_photos.dispatch_not_found", {
    tenantId,
    actorId,
    reason: next.reason,
  });
  return null;
}

/**
 * Fetch image attachments and create CrewDispatchPhoto rows on Village.
 * Non-crew roles and non-image MIME types are skipped. Failures are logged
 * and never thrown (inbound turn must continue).
 */
export async function attachInboundCrewPhotos(
  args: AttachInboundCrewPhotosArgs,
): Promise<{ attached: number; dispatchId: string | null }> {
  if (args.role !== "crew") {
    return { attached: 0, dispatchId: null };
  }

  const images = args.attachments.filter((a) =>
    isAllowedDispatchPhotoMimeType(a.mimeType),
  );
  if (images.length === 0) {
    return { attached: 0, dispatchId: null };
  }

  const dispatchId = await resolveDispatchIdForCrewPhotos({
    tenantId: args.tenantId,
    actorId: args.actorId,
    conversationId: args.conversationId,
    mode: args.mode,
  });
  if (!dispatchId) {
    return { attached: 0, dispatchId: null };
  }

  let attached = 0;
  for (const image of images) {
    try {
      const resp = await fetch(image.url, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!resp.ok) {
        logger.warn("attach_crew_photos.fetch_failed", {
          url: image.url,
          status: resp.status,
        });
        continue;
      }
      const base64 = Buffer.from(await resp.arrayBuffer()).toString("base64");
      const fileName = dispatchPhotoFileNameFromUrl(image.url, image.mimeType);
      const photoId = await uploadCrewDispatchPhoto({
        providerProfileId: args.tenantId,
        dispatchId,
        fileName,
        mimeType: image.mimeType,
        base64,
      });
      if (photoId) attached += 1;
    } catch (err) {
      logger.warn("attach_crew_photos.image_failed", {
        url: image.url,
        dispatchId,
        err: String(err),
      });
    }
  }

  if (attached > 0) {
    logger.info("attach_crew_photos.attached", {
      tenantId: args.tenantId,
      dispatchId,
      attached,
    });
  }

  return { attached, dispatchId };
}
