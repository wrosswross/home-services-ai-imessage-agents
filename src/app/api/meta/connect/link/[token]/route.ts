import { NextResponse, type NextRequest } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { findConnectLink, linkState } from "@/records/lib/meta/connect/links";
import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";

/**
 * The connect page's landing data (public, the token is the credential):
 * the business, who asked, and until when the link works. The first open is
 * logged for the owner. Shows nothing about customers or money.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const link = await findConnectLink(token);
  if (!link || !isMetaLeadAdsOnForProvider(link.providerProfileId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const provider = await prisma.providerProfile.findUnique({
    where: { id: link.providerProfileId },
    select: { businessName: true, timezone: true, user: { select: { firstName: true } } },
  });
  const state = linkState(link);

  if (state === "open" && !link.openedAt) {
    await prisma.metaConnectLink.updateMany({
      where: { id: link.id, openedAt: null },
      data: { openedAt: new Date() },
    });
    await recordMetaConnectionEvent({
      providerProfileId: link.providerProfileId,
      kind: "link_opened",
      actorName: link.sentToName,
      detail: { linkId: link.id },
    });
  }

  return NextResponse.json({
    state,
    businessName: provider?.businessName?.trim() || null,
    ownerFirstName: provider?.user?.firstName?.trim() || null,
    timeZone: provider?.timezone ?? null,
    expiresAt: link.expiresAt.toISOString(),
  });
}
