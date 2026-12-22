import { prisma } from "@/records/lib/prisma";
import { NextResponse, type NextRequest } from "next/server";
import { recordInvoicePaid } from "@/records/lib/invoices/record-invoice-paid";
import { createClient } from "@/records/lib/supabase/server";

// Offline "mark paid" from the invoice link. Only the signed-in provider who
// owns the invoice may do this: a customer (or anyone holding the link) must
// never be able to flip an invoice to paid without paying.

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const invoice = await prisma.invoice.findUnique({
    where: { token },
    include: {
      providerProfile: { select: { id: true, userId: true, externalPhone: true } },
    },
  });

  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  if (invoice.providerProfile.userId !== user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Receipt drafts already carry paidAt before status flips to paid on send.
  if (invoice.status === "paid" || invoice.paidAt != null) {
    return NextResponse.json({ error: "Invoice is already paid" }, { status: 409 });
  }

  if (invoice.status === "cancelled") {
    return NextResponse.json({ error: "Cannot pay a cancelled invoice" }, { status: 400 });
  }

  const updated = await prisma.invoice.update({
    where: { id: invoice.id },
    data: {
      status: "paid",
      paidAt: new Date(),
      paymentSource: "other",
      stripeCheckoutSessionId: null,
      stripePaymentIntentId: null,
    },
  });

  await recordInvoicePaid(invoice.id);

  if (invoice.customerPhone) {
    const conversation = await prisma.messagingConversation.findFirst({
      where: {
        providerProfileId: invoice.providerProfile.id,
        phone: invoice.customerPhone,
      },
      select: { id: true },
    });

    if (conversation) {
      await prisma.smsMessage.create({
        data: {
          providerProfileId: invoice.providerProfile.id,
          direction: "inbound",
          status: "received",
          fromPhone: invoice.customerPhone,
          toPhone: invoice.providerProfile.externalPhone ?? "",
          body: `Invoice ${invoice.invoiceNumber} marked paid.`,
          kind: "invoice",
          systemPayload: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            token: invoice.token,
            totalCents: invoice.totalCents,
            status: "paid",
            customerName: invoice.customerName,
            customerAddress: invoice.customerAddress ?? null,
          },
        },
      });
      await prisma.messagingConversation.update({
        where: { id: conversation.id },
        data: { updatedAt: new Date() },
      });
    }
  }

  return NextResponse.json({ success: true, invoice: updated });
}
