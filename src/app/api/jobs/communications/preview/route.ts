import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { previewJobCommunications } from "@/lib/provider/job-communication-data";

export const runtime = "nodejs";

const PreviewSchema = z.object({
  scheduledAt: z.string().datetime({ offset: true }),
  customerPhone: z.string().trim().max(32).nullable().optional(),
  customerEmail: z.string().trim().email().max(255).nullable().optional(),
});

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const parsed = PreviewSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid communication preview request" },
      { status: 400 },
    );
  }

  const items = await previewJobCommunications(auth.tenantId, {
    scheduledAt: new Date(parsed.data.scheduledAt),
    customerPhone: parsed.data.customerPhone,
    customerEmail: parsed.data.customerEmail,
  });
  return Response.json({ items });
}
