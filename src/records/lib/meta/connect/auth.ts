import "server-only";

import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { createClient } from "@/records/lib/supabase/server";
import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";
import {
  META_CONNECT_COOKIE,
  openConnectSession,
  type MetaConnectSession,
} from "@/records/lib/meta/connect/session";

/** The signed-in owner, when Meta lead ads is on for them (rollout list). */
export type MetaOwner = {
  userId: string;
  providerProfileId: string;
  businessName: string;
  firstName: string | null;
  email: string | null;
  timezone: string;
};

/**
 * The signed-in provider with Meta lead ads on, or a response to return.
 * Off for this provider answers 404 so the feature stays invisible.
 */
export async function requireMetaOwner(): Promise<MetaOwner | NextResponse> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const provider = await prisma.providerProfile.findUnique({
    where: { userId: user.id },
    select: {
      id: true,
      businessName: true,
      timezone: true,
      user: { select: { firstName: true, email: true } },
    },
  });
  if (!provider || !isMetaLeadAdsOnForProvider(provider.id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return {
    userId: user.id,
    providerProfileId: provider.id,
    businessName: provider.businessName?.trim() || "your business",
    firstName: provider.user?.firstName?.trim() || null,
    email: provider.user?.email ?? null,
    timezone: provider.timezone,
  };
}

/** The connect cookie, when present, readable and for a business that still has Meta lead ads on. */
export async function readConnectSession(): Promise<MetaConnectSession | null> {
  const store = await cookies();
  const session = openConnectSession(store.get(META_CONNECT_COOKIE)?.value);
  if (!session || !isMetaLeadAdsOnForProvider(session.providerProfileId)) return null;
  if (session.mode === "owner") {
    // An owner cookie is only good for that owner: someone else signing in on
    // the same browser within the hour can't pick a Page for their business.
    const owner = await requireMetaOwner();
    if (owner instanceof NextResponse || owner.providerProfileId !== session.providerProfileId) {
      return null;
    }
  }
  return session;
}

/**
 * Who may change a connection's forms or send its test lead: the connector
 * whose cookie made it, or the signed-in owner of the business.
 */
export async function resolveConnectionActor(): Promise<
  { connectionId: string; providerProfileId: string; actorName: string | null } | NextResponse
> {
  const session = await readConnectSession();
  if (session?.connectionId) {
    return {
      connectionId: session.connectionId,
      providerProfileId: session.providerProfileId,
      actorName: session.mode === "owner" ? null : session.metaName,
    };
  }
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  const connection = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true },
  });
  if (!connection) return NextResponse.json({ error: "Not connected" }, { status: 404 });
  return {
    connectionId: connection.id,
    providerProfileId: owner.providerProfileId,
    actorName: null,
  };
}
