// GET /api/prospect/customers/<token>
//
// The prospect's cleaned customer list as a CSV they can keep, whether or not
// they sign up. The token is the access credential.

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function csvCell(value: string | null): string {
  // A leading = + - @ would run as a formula in Excel or Sheets. Phone numbers
  // ("+14045550101") are the one legitimate leading "+".
  const raw = value ?? "";
  const isPhone = /^\+\d[\d\s()-]*$/.test(raw);
  const v = !isPhone && /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const draft = await prisma.providerSignupDraft.findUnique({
    where: { customersToken: token },
    select: { id: true, businessName: true },
  });
  if (!draft) return new Response("Not found", { status: 404 });

  const customers = await prisma.prospectCustomer.findMany({
    where: { draftId: draft.id },
    orderBy: { name: "asc" },
    select: {
      name: true,
      phone: true,
      email: true,
      address: true,
      rawAddress: true,
      lastJobDate: true,
      notes: true,
      needsReview: true,
    },
  });
  const header = ["Name", "Phone", "Email", "Address", "Last job", "Notes", "Check this row"];
  const lines = [
    header.join(","),
    ...customers.map((c) =>
      [
        c.name,
        c.phone,
        c.email,
        c.address ?? c.rawAddress,
        c.lastJobDate,
        c.notes,
        c.needsReview ? "yes" : "",
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  const filename = `${(draft.businessName ?? "customers").replace(/[^A-Za-z0-9]+/g, "-")}-customers.csv`;
  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
