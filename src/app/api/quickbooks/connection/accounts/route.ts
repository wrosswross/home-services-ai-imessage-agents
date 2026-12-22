import { NextResponse } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { fetchQboPickAccounts } from "@/records/lib/quickbooks/api";
import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import {
  bankAccounts,
  dateKeyInZone,
  incomeAccounts,
  pickDepositAccount,
  pickIncomeAccount,
} from "@/records/lib/quickbooks/picks";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

/**
 * The confirm screen's choices: the company's bank and income accounts,
 * Village's picks among them, and today in the business's time zone (the
 * latest send-from date). One QuickBooks read per open.
 */
export async function GET() {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const connection = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, status: true },
  });
  if (!connection || connection.status !== "active") {
    return NextResponse.json({ error: "Not connected" }, { status: 409 });
  }
  try {
    const accounts = await fetchQboPickAccounts(connection.id);
    const toChoice = (a: { id: string; name: string }) => ({ id: a.id, name: a.name });
    return NextResponse.json(
      {
        banks: bankAccounts(accounts).map(toChoice),
        income: incomeAccounts(accounts).map(toChoice),
        picks: { deposit: pickDepositAccount(accounts), income: pickIncomeAccount(accounts) },
        today: dateKeyInZone(new Date(), owner.timezone),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof QboNeedsReconnectError) {
      return NextResponse.json({ error: "Reconnect" }, { status: 409 });
    }
    console.error("[quickbooks] account read failed", {
      err: err instanceof Error ? err.message : "unknown",
      intuitTid: (err as { intuitTid?: string | null }).intuitTid ?? null,
    });
    return NextResponse.json({ error: "QuickBooks didn't answer" }, { status: 502 });
  }
}
