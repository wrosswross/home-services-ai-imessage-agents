import { NextResponse, type NextRequest } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { dateKeyInZone, dateKeyToDate, isValidSyncFrom } from "@/records/lib/quickbooks/picks";
import { buildQuickBooksPreview } from "@/records/lib/quickbooks/preview";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

/**
 * The first-sync counts for Ready to send, for the send-from date on screen
 * (`?syncFrom=YYYY-MM-DD`, else the saved one). Reads QuickBooks, writes nothing.
 */
export async function GET(request: NextRequest) {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const connection = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, status: true, syncFrom: true },
  });
  if (!connection || connection.status !== "active") {
    return NextResponse.json({ error: "Not connected" }, { status: 409 });
  }
  const asked = request.nextUrl.searchParams.get("syncFrom");
  let syncFrom = connection.syncFrom;
  if (asked) {
    if (!isValidSyncFrom(asked, dateKeyInZone(new Date(), owner.timezone))) {
      return NextResponse.json({ error: "Invalid date" }, { status: 400 });
    }
    syncFrom = dateKeyToDate(asked);
  }
  if (!syncFrom) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  try {
    const preview = await buildQuickBooksPreview({ connectionId: connection.id, syncFrom });
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof QboNeedsReconnectError) {
      return NextResponse.json({ error: "Reconnect" }, { status: 409 });
    }
    console.error("[quickbooks] preview read failed", {
      err: err instanceof Error ? err.message : "unknown",
      intuitTid: (err as { intuitTid?: string | null }).intuitTid ?? null,
    });
    return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
  }
}
