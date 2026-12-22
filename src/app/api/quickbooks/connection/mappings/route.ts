import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import {
  loadQuickBooksMappings,
  readSendingConnection,
  saveQuickBooksMapping,
} from "@/records/lib/quickbooks/mappings-load";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

const QBO_ID = z.string().min(1).max(64);

// sync_from still parses so a stale client gets a clear 409, not a 400.
const Change = z.discriminatedUnion("role", [
  z.object({ role: z.literal("sync_from"), syncFrom: z.string().max(10) }),
  z.object({
    role: z.enum([
      "deposit",
      "income",
      "tips",
      "stripe_fees",
      "village_fees",
      "refunds_clearing",
      "disputes",
      "card_payments_to_check",
      "stripe_balance_clearing",
      "refund_item",
    ]),
    id: QBO_ID,
  }),
]);

function quickBooksFailure(err: unknown) {
  if (err instanceof QboNeedsReconnectError) {
    return NextResponse.json({ error: "Reconnect" }, { status: 409 });
  }
  console.error("[quickbooks] accounts and items failed", {
    err: err instanceof Error ? err.message : "unknown",
    intuitTid: (err as { intuitTid?: string | null }).intuitTid ?? null,
  });
  return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
}

/** Accounts and items: each mapping Village uses and the QuickBooks name it points to. */
export async function GET() {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const row = await readSendingConnection(owner.providerProfileId);
  if (!row) return NextResponse.json({ error: "Not connected" }, { status: 409 });
  try {
    return NextResponse.json(await loadQuickBooksMappings(row, owner.timezone), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return quickBooksFailure(err);
  }
}

/**
 * Change one mapping. Only what Village sends from now on follows it. The
 * send-from date is refused (409): it is fixed once sending starts.
 */
export async function PATCH(request: NextRequest) {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const parsed = Change.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const result = await saveQuickBooksMapping(
      owner.providerProfileId,
      owner.timezone,
      parsed.data,
    );
    if (result.ok) return NextResponse.json(result.mappings);
    if (result.reason === "not_connected") {
      return NextResponse.json({ error: "Not connected" }, { status: 409 });
    }
    if (result.reason === "locked") {
      return NextResponse.json({ error: "Send-from date is fixed" }, { status: 409 });
    }
    return NextResponse.json(
      { error: result.reason === "invalid" ? "Invalid request" : "Account not found" },
      { status: 400 },
    );
  } catch (err) {
    return quickBooksFailure(err);
  }
}
