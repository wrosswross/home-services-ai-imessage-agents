// Comms -> Village: before Vinny (or the Inbox) sends a drafted quote or
// invoice, count it against the owner's monthly limit. Village owns plans and
// the usage count, so comms asks here instead of reading the plan itself.
// Signed with COMMS_INTERNAL_SECRET; the owner is the resolved tenant.
//
// A document that already counted, or one that was already sent, passes
// straight through, so a resend or a send that came through the Village app
// (which claims first, then delegates delivery to comms) never counts twice.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { claimDocumentUsageOnSend } from "@/records/lib/billing/document-usage";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";
import { prisma } from "@/records/lib/prisma";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  kind: z.enum(["quote", "invoice"]),
  documentId: z.string().uuid(),
});

const DOCUMENT_SELECT = {
  id: true,
  status: true,
  usageCountedAt: true,
  customerName: true,
} as const;

export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const { providerProfileId, kind, documentId } = parsed.data;

  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { userId: true },
  });
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

  const where = { id: documentId, providerProfileId };
  const document =
    kind === "quote"
      ? await prisma.quote.findFirst({ where, select: DOCUMENT_SELECT })
      : await prisma.invoice.findFirst({ where, select: DOCUMENT_SELECT });
  if (!document) return NextResponse.json({ error: "Document not found" }, { status: 404 });

  // Only a first send spends a credit. Anything past draft already went out.
  if (document.status !== "draft") return NextResponse.json({ allowed: true });

  const usage = await claimDocumentUsageOnSend({
    kind,
    providerProfileId,
    access: await getProviderPlanAccess(profile.userId),
    document,
  });
  if (usage.ok) return NextResponse.json({ allowed: true });

  return NextResponse.json({
    allowed: false,
    used: usage.upgrade.used ?? null,
    included: usage.upgrade.included ?? null,
    resetsOn: usage.upgrade.resetsOn ?? null,
  });
}
