// Which photos a booking page tool may use: only ones this owner texted in
// THIS chat. The URL the model passes is just a lookup key. We only ever
// download a URL the inbound webhook stored for a photo this owner sent here,
// never an arbitrary link.

import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

/** A photo picked by default must be in the owner's latest message, and recent. */
export const DEFAULT_PHOTO_MAX_AGE_MS = 15 * 60 * 1000;

export type OwnerPhoto = { storageUrl: string; filename: string; messageBody: string | null };

/** An owner photo plus when it was sent, so two can be told apart in words. */
export type SentPhoto = OwnerPhoto & {
  /** When its message arrived, epoch ms. */
  sentAt: number;
  /** Its place among the files in that message, in the order they were stored, from 0. */
  position: number;
};

const PHOTO_SELECT = {
  storageUrl: true,
  filename: true,
  message: { select: { body: true } },
} as const;

const toPhoto = (row: { storageUrl: string; filename: string; message: { body: string | null } }) => ({
  storageUrl: row.storageUrl,
  filename: row.filename,
  messageBody: row.message.body,
});

/** Inbound messages from this owner, in this chat, in this tenant. */
const ownerMessageWhere = (ctx: Ctx) => ({
  conversationId: ctx.conversationId,
  direction: "inbound" as const,
  authorActorId: ctx.actorId,
  conversation: { tenantId: ctx.tenantId },
});

/**
 * One photo. With a URL: that exact photo if this owner sent it here. With no
 * URL: only a photo in the owner's latest message from the last 15 minutes,
 * so an old job photo can't become the public logo.
 */
export async function findOwnerPhoto(ctx: Ctx, image: string | undefined): Promise<OwnerPhoto | null> {
  const ownerMessage = ownerMessageWhere(ctx);
  if (image) {
    // The stored type can be generic (octet-stream) for a real photo, so an
    // exact URL match is enough; Village checks the bytes are an image.
    const row = await prisma.messageAttachment.findFirst({
      where: { storageUrl: image, message: ownerMessage },
      orderBy: { createdAt: "desc" },
      select: PHOTO_SELECT,
    });
    return row ? toPhoto(row) : null;
  }
  const latest = await prisma.message.findFirst({
    where: ownerMessage,
    orderBy: { createdAt: "desc" },
    select: {
      createdAt: true,
      body: true,
      attachments: {
        where: { mimeType: { startsWith: "image/" } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { storageUrl: true, filename: true },
      },
    },
  });
  const photo = latest?.attachments[0];
  if (!latest || !photo) return null;
  if (Date.now() - latest.createdAt.getTime() > DEFAULT_PHOTO_MAX_AGE_MS) return null;
  return { ...photo, messageBody: latest.body };
}

/** The photo at this URL, if this owner sent it in this chat. Same rule as findOwnerPhoto. */
export async function findSentPhoto(ctx: Ctx, image: string): Promise<SentPhoto | null> {
  const row = await prisma.messageAttachment.findFirst({
    where: { storageUrl: image, message: ownerMessageWhere(ctx) },
    orderBy: { createdAt: "desc" },
    select: {
      storageUrl: true,
      filename: true,
      message: {
        select: {
          body: true,
          createdAt: true,
          attachments: { orderBy: { createdAt: "asc" }, select: { storageUrl: true } },
        },
      },
    },
  });
  if (!row) return null;
  const stored = row.message.attachments.findIndex((a) => a.storageUrl === row.storageUrl);
  return {
    storageUrl: row.storageUrl,
    filename: row.filename,
    messageBody: row.message.body,
    sentAt: row.message.createdAt.getTime(),
    position: Math.max(stored, 0),
  };
}

/**
 * The photos in the owner's latest message, in the order they were sent, when
 * that message is under 15 minutes old. Capped at `take` so the caller can
 * tell "more than two" from "two".
 */
export async function findLatestSentPhotos(ctx: Ctx, take: number): Promise<SentPhoto[]> {
  const latest = await prisma.message.findFirst({
    where: ownerMessageWhere(ctx),
    orderBy: { createdAt: "desc" },
    select: {
      createdAt: true,
      body: true,
      attachments: {
        where: { mimeType: { startsWith: "image/" } },
        orderBy: { createdAt: "asc" },
        take,
        select: { storageUrl: true, filename: true },
      },
    },
  });
  if (!latest || latest.attachments.length === 0) return [];
  if (Date.now() - latest.createdAt.getTime() > DEFAULT_PHOTO_MAX_AGE_MS) return [];
  return latest.attachments.map((photo, index) => ({
    ...photo,
    messageBody: latest.body,
    sentAt: latest.createdAt.getTime(),
    position: index,
  }));
}
