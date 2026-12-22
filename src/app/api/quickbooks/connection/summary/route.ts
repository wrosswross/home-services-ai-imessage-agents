import { NextResponse } from "next/server";

import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { getQuickBooksSummary } from "@/records/lib/quickbooks/summary";

/**
 * The QuickBooks screen's summary card and the Ledger line. 404
 * when QuickBooks is off for this business. No QuickBooks call.
 */
export async function GET() {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  return NextResponse.json(await getQuickBooksSummary(owner.providerProfileId, owner.timezone), {
    headers: { "Cache-Control": "no-store" },
  });
}
