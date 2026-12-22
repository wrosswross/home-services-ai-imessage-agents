import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { logger } from "@/lib/logger";
import {
  CommunicationSampleRateLimitError,
  isCommunicationSampleId,
  sendCommunicationSample,
} from "@/lib/provider/send-communication-sample";

export const runtime = "nodejs";

const BodySchema = z
  .object({
    controlId: z.string().min(1),
  })
  .strict();

export async function POST(req: Request): Promise<Response> {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error as Response;

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !isCommunicationSampleId(parsed.data.controlId)) {
    return Response.json(
      { error: "Unknown communication sample" },
      { status: 400 },
    );
  }

  try {
    const result = await sendCommunicationSample(
      auth.tenantId,
      parsed.data.controlId,
    );
    return Response.json(result, { status: result.inProgress ? 202 : 200 });
  } catch (error) {
    if (error instanceof CommunicationSampleRateLimitError) {
      return Response.json(
        { error: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }

    logger.error("communication_sample.send_failed", {
      tenantId: auth.tenantId,
      controlId: parsed.data.controlId,
      error: String(error),
    });
    return Response.json(
      { error: "Could not send this sample. Please try again." },
      { status: 500 },
    );
  }
}
