import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  authorizeInternalRequest,
  contractError,
  contractResult,
  firstIssue,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";
import { recordLeadText } from "@/records/lib/provider-leads/text";

export const runtime = "nodejs";

const bodySchema = z.object({
  phone: z.string().trim().min(7).max(40),
  direction: z.enum(["inbound", "outbound"]),
  channel: z.enum(["text", "call"]).default("text"),
  by: z.enum(["owner", "vinny"]).optional(),
  name: z.string().trim().max(100).optional(),
  text: z.string().max(2000).optional(),
  at: z.string().datetime().optional(),
});

/**
 * The messaging side reports a customer text or call it
 * handled, so a new person becomes a lead, an outbound reply makes a lead
 * Contacted, and a text back reopens an Unresponsive lead. Comms sends its
 * message id as the Idempotency-Key. Never messages anyone. Called by
 * the messaging side.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;

  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return toResponse(contractError("invalid", firstIssue(parsed.error.issues), 400));
  }
  const body = parsed.data;

  return runIdempotent(request, { tenant: auth.tenant, scope: "leads.text" }, async () => {
    const result = await recordLeadText({
      providerProfileId: auth.tenant.providerProfileId,
      phone: body.phone,
      direction: body.direction,
      channel: body.channel,
      by: body.by,
      name: body.name ?? null,
      text: body.text ?? null,
      at: body.at ? new Date(body.at) : undefined,
    });
    return contractResult(result);
  });
}
