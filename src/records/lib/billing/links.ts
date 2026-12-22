import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";

export const BILLING_LINK_ACTIONS = ["lite", "pro", "update_card", "usage_overage"] as const;
export type BillingLinkAction = (typeof BILLING_LINK_ACTIONS)[number];

/** A day: long enough to tap it tonight, short enough that a forwarded text goes stale. */
export const BILLING_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** Card links open the owner's billing portal (invoices, cancel), so they work once. */
const SINGLE_USE: ReadonlySet<BillingLinkAction> = new Set(["update_card"]);

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Mint a link for one owner and one action. The raw token exists only in the returned URL. */
export async function createBillingLink(input: {
  providerProfileId: string;
  action: BillingLinkAction;
  source: string;
  now?: Date;
}): Promise<{ url: string; expiresAt: Date }> {
  const token = randomBytes(24).toString("base64url");
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + BILLING_LINK_TTL_MS);
  await prisma.billingLink.create({
    data: {
      tokenHash: hashToken(token),
      providerProfileId: input.providerProfileId,
      action: input.action,
      source: input.source.slice(0, 40),
      expiresAt,
    },
  });
  return { url: `${getSiteUrl().replace(/\/$/, "")}/billing/${token}`, expiresAt };
}

export type OpenBillingLink = {
  id: string;
  action: BillingLinkAction;
  providerProfileId: string;
  userId: string;
  businessName: string | null;
  singleUse: boolean;
};

export type BillingLinkLookup =
  | { ok: true; link: OpenBillingLink }
  | { ok: false; reason: "not_found" | "expired" | "used" };

/** Read a link without spending it. Link previews (iMessage) only ever GET, so this must stay read-only. */
export async function findBillingLink(token: string, now = new Date()): Promise<BillingLinkLookup> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return { ok: false, reason: "not_found" };
  const row = await prisma.billingLink.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      id: true,
      action: true,
      expiresAt: true,
      usedAt: true,
      providerProfileId: true,
      providerProfile: { select: { userId: true, businessName: true } },
    },
  });
  if (!row || !(BILLING_LINK_ACTIONS as readonly string[]).includes(row.action)) {
    return { ok: false, reason: "not_found" };
  }
  const action = row.action as BillingLinkAction;
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (row.usedAt && SINGLE_USE.has(action)) return { ok: false, reason: "used" };
  return {
    ok: true,
    link: {
      id: row.id,
      action,
      providerProfileId: row.providerProfileId,
      userId: row.providerProfile.userId,
      businessName: row.providerProfile.businessName,
      singleUse: SINGLE_USE.has(action),
    },
  };
}

/**
 * Spend a single-use link. Returns false when someone else spent it first,
 * so two taps can't both open the billing portal.
 */
export async function spendBillingLink(link: OpenBillingLink, now = new Date()): Promise<boolean> {
  if (!link.singleUse) {
    await prisma.billingLink.update({ where: { id: link.id }, data: { usedAt: now } });
    return true;
  }
  const spent = await prisma.billingLink.updateMany({
    where: { id: link.id, usedAt: null },
    data: { usedAt: now },
  });
  return spent.count === 1;
}
