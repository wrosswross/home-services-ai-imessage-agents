import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import { fetchQboPickAccounts } from "@/records/lib/quickbooks/api";
import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { getQuickBooksView, startSending } from "@/records/lib/quickbooks/connection";
import {
  bankAccounts,
  dateKeyInZone,
  incomeAccounts,
  isValidSyncFrom,
} from "@/records/lib/quickbooks/picks";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

const Body = z.object({
  syncFrom: z.string().max(10),
  depositAccountId: z.string().min(1).max(64),
  incomeAccountId: z.string().min(1).max(64),
});

/**
 * Start sending. The account ids are checked against QuickBooks again so a
 * stale screen can't save an account that is gone or of the wrong type.
 */
export async function POST(request: NextRequest) {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { syncFrom, depositAccountId, incomeAccountId } = parsed.data;
  if (!isValidSyncFrom(syncFrom, dateKeyInZone(new Date(), owner.timezone))) {
    return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }

  const connection = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, status: true },
  });
  if (!connection || connection.status !== "active") {
    return NextResponse.json({ error: "Not connected" }, { status: 409 });
  }

  let accounts;
  try {
    accounts = await fetchQboPickAccounts(connection.id);
  } catch (err) {
    if (err instanceof QboNeedsReconnectError) {
      return NextResponse.json({ error: "Reconnect" }, { status: 409 });
    }
    return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
  }
  const deposit = bankAccounts(accounts).find((a) => a.id === depositAccountId);
  const income = incomeAccounts(accounts).find((a) => a.id === incomeAccountId);
  if (!deposit || !income) {
    return NextResponse.json({ error: "Account not found" }, { status: 400 });
  }

  const ok = await startSending(owner.providerProfileId, {
    syncFrom,
    depositAccount: { id: deposit.id, name: deposit.name },
    incomeAccount: { id: income.id, name: income.name },
  });
  if (!ok) return NextResponse.json({ error: "Not connected" }, { status: 409 });
  // The first push. Nothing went to QuickBooks before this tap.
  await queueQuickBooksSync(owner.providerProfileId, "start");
  return NextResponse.json(await getQuickBooksView(owner.providerProfileId));
}
