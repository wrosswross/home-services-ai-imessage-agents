import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { saveCustomerPick } from "@/records/lib/quickbooks/customer-pick";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

const Body = z.object({
  customerId: z.string().uuid(),
  /** Null: "Add as a new customer". */
  qboCustomerId: z
    .string()
    .regex(/^\d{1,32}$/)
    .nullable(),
});

/** "Which Lisa Park?": the owner's pick, remembered once. */
export async function POST(request: NextRequest) {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const connection = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, status: true, realmId: true },
  });
  if (!connection || connection.status !== "active") {
    return NextResponse.json({ error: "Not connected" }, { status: 409 });
  }
  try {
    const result = await saveCustomerPick({
      connectionId: connection.id,
      realmId: connection.realmId,
      providerProfileId: owner.providerProfileId,
      customerId: parsed.data.customerId,
      qboCustomerId: parsed.data.qboCustomerId,
    });
    if (!result.ok) {
      const status = result.reason === "already_linked" ? 409 : 404;
      return NextResponse.json({ error: result.reason }, { status });
    }
  } catch (err) {
    if (err instanceof QboNeedsReconnectError) {
      return NextResponse.json({ error: "Reconnect" }, { status: 409 });
    }
    return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
  }
  // Before Start sending this does nothing; after, the push picks it up.
  await queueQuickBooksSync(owner.providerProfileId, "owner_pick");
  return NextResponse.json({ ok: true });
}
