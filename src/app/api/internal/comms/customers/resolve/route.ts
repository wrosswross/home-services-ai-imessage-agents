import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveCustomerForTenant } from "@/records/lib/internal-comms/customers";
import {
  authorizeInternalRequest,
  contractError,
  contractResult,
  firstIssue,
  readJsonBody,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

const bodySchema = z
  .object({
    name: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(40).optional(),
    email: z.string().trim().max(255).optional(),
  })
  .refine((data) => Boolean(data.name || data.phone || data.email), {
    message: "Send a name, phone or email",
  });

/**
 * Match what the owner said to one CRM customer, or return up
 * to three to ask about by name. Read-only, so no Idempotency-Key.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;

  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return toResponse(contractError("invalid", firstIssue(parsed.error.issues), 400));
  }

  const resolution = await resolveCustomerForTenant({
    providerProfileId: auth.tenant.providerProfileId,
    ...parsed.data,
  });
  return toResponse(contractResult(resolution));
}
