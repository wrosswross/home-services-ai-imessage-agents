import type { NextRequest } from "next/server";
import { z } from "zod";

import { voidInvoiceForTenant } from "@/records/lib/internal-comms/invoices";
import {
  authorizeInternalRequest,
  contractError,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Cancel a duplicate invoice with a reason. Never messages the customer. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return toResponse(contractError("invalid", "id must be a UUID", 400));
  }
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "invoices.void" }, () =>
    voidInvoiceForTenant(auth.tenant, id, body),
  );
}
