import crypto from "node:crypto";
import { z } from "zod";

import { env } from "@/lib/env";
import { sendLeadWelcomeNow } from "@/lib/lead-welcome/send";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const LeadSignupSchema = z.object({
  email: z.string().email(),
  // Source page/system identifier from village app.
  source: z.string().trim().min(1).max(128).optional(),
  // ISO timestamp from village app.
  submittedAt: z.string().datetime().optional(),
});

const SIGNATURE_HEADER = "x-village-signature";

function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = env.LEAD_WEBHOOK_SECRET;
  if (!secret || !signature) return false;

  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const expectedBuffer = Buffer.from(expected, "utf8");
  const providedBuffer = Buffer.from(signature, "utf8");
  if (expectedBuffer.length !== providedBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}

export async function POST(req: Request) {
  const rawBody = await req.text();
  const signature = req.headers.get(SIGNATURE_HEADER);

  if (!env.LEAD_WEBHOOK_SECRET) {
    logger.error("lead_signup_webhook.secret_missing");
    return new Response("server misconfigured", { status: 503 });
  }

  if (!verifyWebhookSignature(rawBody, signature)) {
    return new Response("invalid signature", { status: 401 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return new Response("malformed json", { status: 400 });
  }

  const parsed = LeadSignupSchema.safeParse(parsedJson);
  if (!parsed.success) {
    logger.warn("lead_signup_webhook.invalid_payload", {
      errors: parsed.error.flatten(),
    });
    return new Response("invalid payload", { status: 400 });
  }

  const { email, source, submittedAt } = parsed.data;
  // Keep parsed values for logs/debug provenance even though send uses only email.
  logger.info("lead_signup_webhook.accepted", {
    email,
    source: source ?? "village.example.com",
    submittedAt: submittedAt ?? new Date().toISOString(),
  });

  const result = await sendLeadWelcomeNow(email);
  if (result.status === "sent" || result.status === "queued") {
    return Response.json({ ok: true, status: result.status });
  }

  logger.error("lead_signup_webhook.send_failed", {
    email,
    status: result.status,
    reason: result.reason ?? null,
  });
  return Response.json({ ok: false, status: result.status, reason: result.reason }, { status: 502 });
}
