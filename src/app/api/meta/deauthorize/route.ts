import { NextResponse, type NextRequest } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { markConnectionStopped } from "@/records/lib/meta/health/stop";
import { parseSignedRequest, readSignedRequestParam } from "@/records/lib/meta/signed-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta's Deauthorize Callback URL (App Dashboard, Facebook Login for
 * Business, Settings). Meta POSTs a `signed_request` when someone removes
 * Village in their Facebook settings; it carries their app-scoped user_id
 * (and a profile_id when a Page removed it). Every connection that person
 * made stops at once: the owner gets Needs You and one text, the connector
 * an email with a new link. Answers 200 for any valid request.
 */
export async function POST(request: NextRequest) {
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appSecret) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const payload = parseSignedRequest(await readSignedRequestParam(request), appSecret);
  if (!payload) return NextResponse.json({ error: "Invalid signed_request" }, { status: 400 });

  const or = [
    ...(payload.userId ? [{ metaUserId: payload.userId }] : []),
    ...(payload.profileId ? [{ pageId: payload.profileId }] : []),
  ];
  if (or.length === 0) return NextResponse.json({ ok: true, stopped: 0 });

  const connections = await prisma.metaPageConnection.findMany({
    where: { OR: or, status: "active" },
    select: { id: true },
  });
  let stopped = 0;
  for (const connection of connections) {
    const done = await markConnectionStopped({
      connectionId: connection.id,
      reason: "app_removed",
      detail: "deauthorize callback",
      actorName: "Facebook",
      eventKind: "deauthorized",
    });
    if (done) stopped += 1;
  }
  return NextResponse.json({ ok: true, stopped });
}
