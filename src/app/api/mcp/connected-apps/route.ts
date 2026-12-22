import { NextResponse, type NextRequest } from "next/server";
import { resolveProviderProfile } from "@/records/lib/auth/provider";
import { getStytchClient } from "@/records/lib/mcp/stytch-client";
import { listGrantsForProvider, markGrantRevoked, upsertGrantFromToken } from "@/records/lib/mcp/grants";
import { prisma } from "@/records/lib/prisma";
import { createClient } from "@/records/lib/supabase/server";
import { attestSupabaseAccessToken } from "@/records/lib/mcp/stytch-attest";

/**
 * List Connected Apps grants for the signed-in provider (Stytch + local audit).
 */
export async function GET() {
  const { profile, error, status } = await resolveProviderProfile();
  if (!profile) {
    return NextResponse.json({ error: error ?? "Unauthorized" }, { status });
  }

  let grants = await listGrantsForProvider(profile.id);
  let stytchUserId = grants[0]?.stytchUserId ?? null;

  // If we have no local grants yet, bridge the current Village session to learn
  // the Stytch user id and pull Connected Apps from Stytch.
  if (!stytchUserId) {
    try {
      const supabase = await createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        const attested = await attestSupabaseAccessToken(session.access_token, session.user.id);
        stytchUserId = attested.stytchUserId;
      }
    } catch (err) {
      console.error("[mcp] attest for connected-apps list", err);
    }
  }

  let remote: Array<{
    connected_app_id: string;
    name?: string;
    scopes_granted?: string;
  }> = [];

  if (stytchUserId) {
    try {
      const client = getStytchClient();
      const resp = await client.users.connectedApps({ user_id: stytchUserId });
      remote = (resp.connected_apps ?? []).map((app) => ({
        connected_app_id: app.connected_app_id,
        name: app.name,
        scopes_granted: app.scopes_granted,
      }));

      // Sync remote consents into local audit for settings + lastUsed tracking
      for (const app of remote) {
        const scopes = (app.scopes_granted ?? "").split(/\s+/).filter(Boolean);
        await upsertGrantFromToken({
          providerProfileId: profile.id,
          stytchUserId,
          clientId: app.connected_app_id,
          clientName: app.name ?? null,
          scopes,
        });
      }
      grants = await listGrantsForProvider(profile.id);
    } catch (err) {
      console.error("[mcp] list connected apps", err);
    }
  }

  const byClient = new Map(remote.map((a) => [a.connected_app_id, a]));

  return NextResponse.json({
    grants: grants.map((g) => {
      const remoteApp = g.clientId ? byClient.get(g.clientId) : undefined;
      return {
        id: g.id,
        clientId: g.clientId,
        clientName: remoteApp?.name ?? g.clientName ?? "Connected app",
        scopes: g.scopes,
        createdAt: g.createdAt.toISOString(),
        lastUsedAt: g.lastUsedAt?.toISOString() ?? null,
      };
    }),
  });
}

export async function DELETE(request: NextRequest) {
  const { profile, error, status } = await resolveProviderProfile();
  if (!profile) {
    return NextResponse.json({ error: error ?? "Unauthorized" }, { status });
  }

  const body = (await request.json().catch(() => null)) as {
    grantId?: string;
    clientId?: string;
  } | null;

  const grantId = body?.grantId;
  if (!grantId) {
    return NextResponse.json({ error: "grantId is required" }, { status: 400 });
  }

  const grant = await prisma.mcpGrantAudit.findFirst({
    where: {
      id: grantId,
      providerProfileId: profile.id,
      revokedAt: null,
    },
  });

  if (!grant) {
    return NextResponse.json({ error: "Grant not found" }, { status: 404 });
  }

  if (grant.clientId) {
    try {
      const client = getStytchClient();
      await client.users.revoke({
        user_id: grant.stytchUserId,
        connected_app_id: grant.clientId,
      });
    } catch (err) {
      console.error("[mcp] revoke connected app", err);
      return NextResponse.json(
        {
          error: "Could not revoke access with the authorization server. Try again.",
        },
        { status: 502 },
      );
    }
    await markGrantRevoked({
      providerProfileId: profile.id,
      stytchUserId: grant.stytchUserId,
      clientId: grant.clientId,
    });
  } else {
    await prisma.mcpGrantAudit.update({
      where: { id: grant.id },
      data: { revokedAt: new Date() },
    });
  }

  return NextResponse.json({ ok: true });
}
