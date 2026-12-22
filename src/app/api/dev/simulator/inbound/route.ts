// POST /api/dev/simulator/inbound
// Simulator Real mode: directly emits a comms/inbound.sms Inngest event so the
// full processInbound pipeline runs without needing a real Blooio webhook.
// Gated to non-production only.

import { z } from "zod";
import crypto from "node:crypto";

import { inngest } from "@/lib/inngest";

export const runtime = "nodejs";

const SimulatorInboundSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  body: z.string(),
  messageSid: z.string().optional(),
  receivedAt: z.string().optional(),
});

export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return new Response("Not found", { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("malformed body", { status: 400 });
  }

  const parsed = SimulatorInboundSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  await inngest.send({
    name: "comms/inbound.sms",
    data: {
      messageSid: parsed.data.messageSid ?? crypto.randomUUID(),
      from: parsed.data.from,
      to: parsed.data.to,
      body: parsed.data.body,
      receivedAt: parsed.data.receivedAt ?? new Date().toISOString(),
    },
  });

  return Response.json({ ok: true });
}
