import "server-only";

import { NextResponse } from "next/server";

import { getAuthClaims, requireProviderProfileId } from "@/records/lib/auth/claims";
import { prisma } from "@/records/lib/prisma";
import { isQuickBooksOnForProvider } from "@/records/lib/quickbooks/rollout";

/** The signed-in owner, when QuickBooks is on for their business (allowlist and Pro). */
export type QuickBooksOwner = {
  userId: string;
  providerProfileId: string;
  timezone: string;
};

/**
 * The signed-in account holder with QuickBooks on, or a response to return.
 * Off for this business answers 404 so the feature stays invisible. Only the
 * business's own login connects or disconnects (roles decision); a bookkeeper
 * view comes with roles.
 */
export async function requireQuickBooksOwner(): Promise<QuickBooksOwner | NextResponse> {
  return resolveQuickBooksOwner(false);
}

/**
 * Disconnect's guard, and only Disconnect's. A business that leaves Pro or
 * the allowlist still has a live grant at Intuit, and the owner must be able
 * to give it back. So when QuickBooks is off, an owner whose business still
 * has a connection row passes; with no row it stays a 404. Every other route
 * keeps requireQuickBooksOwner, so nothing else opens up.
 */
export async function requireQuickBooksOwnerToDisconnect(): Promise<
  QuickBooksOwner | NextResponse
> {
  return resolveQuickBooksOwner(true);
}

async function resolveQuickBooksOwner(
  allowWithConnection: boolean,
): Promise<QuickBooksOwner | NextResponse> {
  const auth = await getAuthClaims();
  if (!auth) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  let providerProfileId: string;
  try {
    providerProfileId = await requireProviderProfileId(auth.userId, auth.claims);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const provider = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { id: true, tier: true, planSource: true, timezone: true },
  });
  if (!provider) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const owner = {
    userId: auth.userId,
    providerProfileId: provider.id,
    timezone: provider.timezone,
  };
  if (isQuickBooksOnForProvider(provider)) return owner;
  if (allowWithConnection) {
    const connection = await prisma.quickBooksConnection.findUnique({
      where: { providerProfileId: provider.id },
      select: { id: true },
    });
    if (connection) return owner;
  }
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
