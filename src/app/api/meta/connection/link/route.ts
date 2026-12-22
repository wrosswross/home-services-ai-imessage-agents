import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import { requireMetaOwner } from "@/records/lib/meta/connect/auth";
import { buildConnectLinkEmail, sendConnectLinkEmail } from "@/records/lib/meta/connect/email";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { createConnectLink, revokeOpenConnectLinks } from "@/records/lib/meta/connect/links";
import { getMetaOwnerView } from "@/records/lib/meta/connect/owner-state";

/**
 * "Someone else runs our ads": a one-time connect link, emailed to
 * them (never texted), or copied for the owner to send from their own phone.
 * POST makes a new link (any open one is revoked); DELETE cancels it.
 */

const bodySchema = z.discriminatedUnion("delivery", [
  z.object({
    delivery: z.literal("email"),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().toLowerCase().email().max(254),
  }),
  z.object({
    delivery: z.literal("copy"),
    name: z.string().trim().max(200).optional(),
  }),
]);

export async function POST(request: NextRequest) {
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const input = parsed.data;

  const existing = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true },
  });
  const name = input.name?.trim() || null;
  const email = input.delivery === "email" ? input.email : null;
  const link = await createConnectLink({
    providerProfileId: owner.providerProfileId,
    createdByUserId: owner.userId,
    purpose: existing ? "reconnect" : "connect",
    sentToName: name,
    sentToEmail: email,
  });

  if (input.delivery === "email") {
    try {
      await sendConnectLinkEmail({
        to: input.email,
        replyTo: owner.email,
        businessName: owner.businessName,
        email: buildConnectLinkEmail({
          recipientName: name,
          ownerFirstName: owner.firstName,
          businessName: owner.businessName,
          url: link.url,
          expiresAt: link.expiresAt,
          timeZone: owner.timezone,
        }),
      });
    } catch (err) {
      console.error("[meta-connect] link email failed", { err: String(err).slice(0, 200) });
      // A link nobody received shouldn't sit as "waiting".
      await revokeOpenConnectLinks(owner.providerProfileId);
      return NextResponse.json({ error: "Email failed" }, { status: 502 });
    }
  }

  await recordMetaConnectionEvent({
    providerProfileId: owner.providerProfileId,
    connectionId: existing?.id ?? null,
    kind: "link_sent",
    actorName: owner.firstName,
    detail: { linkId: link.id, delivery: input.delivery, sentToName: name, sentToEmail: email },
  });

  const view = await getMetaOwnerView(owner.providerProfileId);
  // The URL is returned only for "copy"; an emailed link stays in the email.
  return NextResponse.json(input.delivery === "copy" ? { ...view, url: link.url } : view);
}

export async function DELETE() {
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  await revokeOpenConnectLinks(owner.providerProfileId);
  return NextResponse.json(await getMetaOwnerView(owner.providerProfileId));
}
