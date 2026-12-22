import { NextResponse } from "next/server";

import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { loadRefundItemChoices, readSendingConnection } from "@/records/lib/quickbooks/mappings-load";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

/** The service items the Refunds row can point at. Read only when that row opens. */
export async function GET() {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const row = await readSendingConnection(owner.providerProfileId);
  if (!row) return NextResponse.json({ error: "Not connected" }, { status: 409 });
  try {
    return NextResponse.json(
      { items: await loadRefundItemChoices(row.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof QboNeedsReconnectError) {
      return NextResponse.json({ error: "Reconnect" }, { status: 409 });
    }
    console.error("[quickbooks] item read failed", {
      err: err instanceof Error ? err.message : "unknown",
    });
    return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
  }
}
