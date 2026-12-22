import type { NextRequest } from "next/server";

import { getCustomerTotalsForTenant } from "@/records/lib/internal-comms/customer-totals";
import { authorizeInternalRequest, toResponse } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Lifetime, jobs and balance for one customer, exactly as the Customers tab counts them. Read-only. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(
    await getCustomerTotalsForTenant(auth.tenant, request.nextUrl.searchParams.get("id")),
  );
}
