// Dev-only: list recent provider profiles for the local simulator.

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  if (process.env.NODE_ENV === "production") {
    return new Response("Not found", { status: 404 });
  }

  const rows = await prisma.$queryRaw<
    Array<{ id: string; business_name: string | null }>
  >`
    SELECT id::text, business_name
    FROM public.provider_profiles
    ORDER BY created_at DESC
    LIMIT 25
  `;

  return Response.json({
    items: rows.map((row) => ({
      id: row.id,
      label: row.business_name ?? row.id,
    })),
  });
}
