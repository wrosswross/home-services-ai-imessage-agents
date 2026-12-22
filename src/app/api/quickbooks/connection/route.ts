import { NextResponse } from "next/server";

import { requireQuickBooksOwner, requireQuickBooksOwnerToDisconnect } from "@/records/lib/quickbooks/auth";
import { disconnectQuickBooks, getQuickBooksView } from "@/records/lib/quickbooks/connection";

/** The QuickBooks screen's state. 404 when QuickBooks is off for this business. */
export async function GET() {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  return NextResponse.json(await getQuickBooksView(owner.providerProfileId), {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Disconnect QuickBooks: revoke at Intuit, then forget the tokens. Works
 * after QuickBooks is turned off for the business (left Pro or the
 * allowlist) as long as a connection row exists, so a grant is never left
 * live at Intuit with no way to give it back.
 */
export async function DELETE() {
  const owner = await requireQuickBooksOwnerToDisconnect();
  if (owner instanceof NextResponse) return owner;
  const result = await disconnectQuickBooks(owner.providerProfileId);
  if (!result.ok) {
    return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
  }
  return NextResponse.json(await getQuickBooksView(owner.providerProfileId));
}
