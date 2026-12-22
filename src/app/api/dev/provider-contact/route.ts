// Dev-only: generate provider profile contact deeplinks for the simulator profile tab.

import { z } from "zod";

import {
  buildProviderContactLinks,
  getProviderEmailInbox,
  getVillageSmsPhone,
} from "@/lib/contact-links";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const QuerySchema = z.object({
  providerProfileId: z.string().uuid(),
});

export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return new Response("Not found", { status: 404 });
  }

  if (!env.CONTACT_TOKEN_SECRET) {
    return Response.json(
      {
        error:
          "CONTACT_TOKEN_SECRET is not configured. Add it to .env.local to generate SMS contact links.",
      },
      { status: 503 },
    );
  }

  const url = new URL(req.url);
  const parsed = QuerySchema.safeParse({
    providerProfileId: url.searchParams.get("providerProfileId"),
  });

  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const providerRows = await prisma.$queryRaw<
    Array<{ id: string; business_name: string | null }>
  >`
    SELECT id::text, business_name
    FROM public.provider_profiles
    WHERE id = ${parsed.data.providerProfileId}::uuid
    LIMIT 1
  `;

  const provider = providerRows[0];
  if (!provider) {
    return Response.json({ error: "Provider profile not found" }, { status: 404 });
  }

  const [villageSmsPhone, providerEmail] = await Promise.all([
    getVillageSmsPhone(),
    getProviderEmailInbox(provider.id),
  ]);

  if (!villageSmsPhone) {
    return Response.json(
      {
        error:
          "No Village SMS number configured. Set BLOOIO_DEFAULT_NUMBER or seed a homeowner_intake endpoint.",
      },
      { status: 503 },
    );
  }

  const links = buildProviderContactLinks({
    providerProfileId: provider.id,
    businessName: provider.business_name,
    villageSmsPhone,
    providerEmail,
  });

  return Response.json(links);
}
