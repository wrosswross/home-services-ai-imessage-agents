import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";

/**
 * One-time connect links (decision 2): the owner sends one to whoever runs
 * their ads, by email only (Village's text number is shared with homeowners),
 * or copies it to send from their own phone. A link works once (used when the
 * Page connects, not when opened), expires in 7 days, and every open and
 * connect is logged for the owner. Only the sha256 of the token is stored.
 */

export const META_CONNECT_LINK_DAYS = 7;

export function newLinkToken(): string {
  return randomBytes(24).toString("base64url");
}

export function hashLinkToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function connectLinkUrl(token: string): string {
  return `${getSiteUrl().replace(/\/$/, "")}/c/${encodeURIComponent(token)}`;
}

export type LinkState = "open" | "used" | "expired" | "revoked";

export function linkState(
  link: { expiresAt: Date; usedAt: Date | null; revokedAt: Date | null },
  now: Date = new Date(),
): LinkState {
  if (link.revokedAt) return "revoked";
  if (link.usedAt) return "used";
  if (link.expiresAt.getTime() <= now.getTime()) return "expired";
  return "open";
}

/**
 * A new link for the business. Any link still open is revoked first, so one
 * link at a time can connect the Page ("Send it again" makes a new one).
 */
export async function createConnectLink(args: {
  providerProfileId: string;
  createdByUserId: string;
  purpose: "connect" | "reconnect";
  sentToName: string | null;
  sentToEmail: string | null;
  now?: Date;
}): Promise<{ id: string; token: string; url: string; expiresAt: Date }> {
  const now = args.now ?? new Date();
  const token = newLinkToken();
  const expiresAt = new Date(now.getTime() + META_CONNECT_LINK_DAYS * 24 * 60 * 60 * 1000);
  const [, link] = await prisma.$transaction([
    prisma.metaConnectLink.updateMany({
      where: {
        providerProfileId: args.providerProfileId,
        usedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { revokedAt: now },
    }),
    prisma.metaConnectLink.create({
      data: {
        providerProfileId: args.providerProfileId,
        createdByUserId: args.createdByUserId,
        purpose: args.purpose,
        sentToName: args.sentToName,
        sentToEmail: args.sentToEmail,
        tokenHash: hashLinkToken(token),
        expiresAt,
      },
      select: { id: true },
    }),
  ]);
  return { id: link.id, token, url: connectLinkUrl(token), expiresAt };
}

/** The link's row by raw token (any state), with what the connect page shows. */
export async function findConnectLink(token: string) {
  if (!token || token.length > 200) return null;
  return prisma.metaConnectLink.findUnique({
    where: { tokenHash: hashLinkToken(token) },
    select: {
      id: true,
      providerProfileId: true,
      purpose: true,
      sentToName: true,
      sentToEmail: true,
      expiresAt: true,
      openedAt: true,
      usedAt: true,
      revokedAt: true,
      connectionId: true,
    },
  });
}

/** The newest link still open for the business (the drawer's "waiting" state). */
export async function findOpenConnectLink(providerProfileId: string, now: Date = new Date()) {
  return prisma.metaConnectLink.findFirst({
    where: { providerProfileId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    select: { id: true, sentToName: true, sentToEmail: true, createdAt: true, expiresAt: true },
  });
}

export async function revokeOpenConnectLinks(providerProfileId: string, now: Date = new Date()) {
  await prisma.metaConnectLink.updateMany({
    where: { providerProfileId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { revokedAt: now },
  });
}
