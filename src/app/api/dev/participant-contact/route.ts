// Dev-only: provider → participant contact deeplinks for the simulator inbox tab.

import { z } from "zod";

import { getProviderEmailInbox, getVillageSmsPhone } from "@/lib/contact-links";
import { buildParticipantContactLinks } from "@/lib/participant-contact-links";

export const runtime = "nodejs";

const QuerySchema = z.object({
  channel: z.enum(["sms", "email"]),
  name: z.string().min(1),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  tenantId: z.string().uuid(),
  subject: z.string().optional(),
});

export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return new Response("Not found", { status: 404 });
  }

  const url = new URL(req.url);
  const parsed = QuerySchema.safeParse({
    channel: url.searchParams.get("channel"),
    name: url.searchParams.get("name"),
    phone: url.searchParams.get("phone") ?? undefined,
    email: url.searchParams.get("email") ?? undefined,
    tenantId: url.searchParams.get("tenantId"),
    subject: url.searchParams.get("subject") ?? undefined,
  });

  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const [villageSmsPhone, villageCcEmail] = await Promise.all([
    getVillageSmsPhone(),
    getProviderEmailInbox(parsed.data.tenantId),
  ]);

  if (parsed.data.channel === "sms" && !villageSmsPhone) {
    return Response.json({ error: "No Village SMS number configured" }, { status: 503 });
  }
  if (parsed.data.channel === "email" && !villageCcEmail) {
    return Response.json({ error: "No provider Village inbox configured" }, { status: 503 });
  }

  const links = buildParticipantContactLinks({
    channel: parsed.data.channel,
    participantDisplayName: parsed.data.name,
    participantPhone: parsed.data.phone ?? null,
    participantEmail: parsed.data.email ?? null,
    villageSmsPhone: villageSmsPhone ?? "",
    villageCcEmail: villageCcEmail ?? "",
    subject: parsed.data.subject,
  });

  if (!links) {
    return Response.json(
      { error: "Missing participant phone or email for the requested channel" },
      { status: 400 },
    );
  }

  return Response.json(links);
}
