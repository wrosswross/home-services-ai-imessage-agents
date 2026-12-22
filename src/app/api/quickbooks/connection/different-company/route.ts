import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { getQuickBooksView } from "@/records/lib/quickbooks/connection";
import { resolveDifferentCompany } from "@/records/lib/quickbooks/different-company";

const Body = z.object({ choice: z.enum(["previous", "fresh"]) });

/**
 * "A different company": go back to the first company (the screen then opens
 * Intuit's page again) or start fresh with the new one (Ready to send again).
 */
export async function POST(request: NextRequest) {
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) return owner;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const result = await resolveDifferentCompany(owner.providerProfileId, parsed.data.choice, {
    timezone: owner.timezone,
  });
  if (!result.ok) return NextResponse.json({ error: "Nothing to answer" }, { status: 409 });
  return NextResponse.json(await getQuickBooksView(owner.providerProfileId));
}
