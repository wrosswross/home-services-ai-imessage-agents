import { prisma } from "@/records/lib/prisma";
import { stripeClient } from "@/records/lib/stripe";
import { createClient } from "@/records/lib/supabase/server";
import { reconcileInvoiceCheckoutSession } from "@/records/lib/invoices/reconcile-invoice-checkout";
import { fieldPaymentStatusFromCheckoutSession } from "@/records/lib/invoices/field-payment-status";
import { bookingFeeCentsForPlanInput } from "@/records/lib/tier/features";
import { parseTipCents } from "@/records/lib/invoices/tip";
import {
  AUTOPAY_RETRY_PAYABLE_MARGIN_MS,
  isAutopayWaitingToRetry,
} from "@/records/lib/autopay/charge-pending";
import { NextResponse, type NextRequest } from "next/server";

async function getInvoiceForPayment(token: string) {
  return prisma.invoice.findUnique({
    where: { token },
    include: {
      providerProfile: {
        select: { id: true, userId: true, stripeConnectId: true, tier: true, planSource: true },
      },
    },
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const invoice = await getInvoiceForPayment(token);

  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user && user.id === invoice.providerProfile.userId) {
    return NextResponse.json({ error: "You can't pay your own invoice." }, { status: 403 });
  }

  if (invoice.status === "paid" || invoice.paidAt != null) {
    return NextResponse.json({ error: "Invoice already paid" }, { status: 400 });
  }
  if (invoice.status === "cancelled") {
    return NextResponse.json({ error: "Cannot pay a cancelled invoice" }, { status: 400 });
  }
  // The saved card is being charged for this invoice (autopay). A second
  // payment through Checkout now would collect twice. A visit waiting days to
  // retry after a decline is payable: the homeowner may use another card.
  const waitingToRetry = isAutopayWaitingToRetry(invoice);
  if (
    !waitingToRetry &&
    (invoice.autopayStatus === "scheduled" || invoice.autopayStatus === "processing")
  ) {
    return NextResponse.json(
      { error: "This invoice is being paid with the card on file." },
      { status: 409 },
    );
  }
  if (!invoice.providerProfile.stripeConnectId) {
    return NextResponse.json(
      { error: "Provider has not finished Stripe onboarding" },
      { status: 400 },
    );
  }

  // Stripe Checkout requires a positive amount above the minimum charge threshold.
  if (invoice.totalCents < 50) {
    return NextResponse.json(
      { error: "Online payment is not available for this invoice amount" },
      { status: 400 },
    );
  }

  // Optional customer tip.
  // and added on top of the invoice total as a separate Checkout line item.
  let body: { tipCents?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const tipCents = parseTipCents(body?.tipCents, invoice.totalCents);

  const origin = new URL(request.url).origin;
  // IMPORTANT: the platform application fee is computed on the invoice total
  // ONLY: never on the tip. Tips flow 100% to the provider's connected account.
  const applicationFeeAmount = bookingFeeCentsForPlanInput(
    {
      tier: invoice.providerProfile.tier,
      planSource: invoice.providerProfile.planSource,
    },
    invoice.totalCents,
  );

  // Omit payment_method_types so Stripe enables dynamic methods (card + wallets).
  const session = await stripeClient.checkout.sessions.create(
    {
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `Invoice ${invoice.invoiceNumber}`,
            },
            unit_amount: invoice.totalCents,
          },
          quantity: 1,
        },
        ...(tipCents > 0
          ? [
              {
                price_data: {
                  currency: "usd" as const,
                  product_data: { name: "Tip" },
                  unit_amount: tipCents,
                },
                quantity: 1,
              },
            ]
          : []),
      ],
      payment_intent_data: {
        ...(applicationFeeAmount > 0 ? { application_fee_amount: applicationFeeAmount } : {}),
        metadata: {
          purpose: "invoice_payment",
          villageInvoiceId: invoice.id,
          villageInvoiceToken: token,
          villageTipCents: String(tipCents),
        },
      },
      success_url: `${origin}/invoices/${token}?paid=true&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/invoices/${token}`,
      metadata: {
        purpose: "invoice_payment",
        villageInvoiceId: invoice.id,
        villageInvoiceToken: token,
        villageTipCents: String(tipCents),
      },
    },
    { stripeAccount: invoice.providerProfile.stripeConnectId },
  );

  // Autopay may have claimed the invoice while this Checkout was being made
  // (the check above ran before the Stripe call). Write the session only if
  // it still has not, so the charge step and this link never both collect.
  // While waiting to retry: only while the same retry is still more than a
  // minute away. The retry's claim closes the Checkout stored here first, and
  // Charge now or a card update moves the slot to now, so a session saved
  // here is always the one that claim sees.
  const saved = await prisma.invoice.updateMany({
    where: waitingToRetry
      ? {
          id: invoice.id,
          status: { notIn: ["paid", "cancelled"] },
          paidAt: null,
          autopayStatus: "scheduled",
          autopayAttemptCount: invoice.autopayAttemptCount,
          autopayNextAttemptAt: { gt: new Date(Date.now() + AUTOPAY_RETRY_PAYABLE_MARGIN_MS) },
        }
      : { id: invoice.id, autopayStatus: { notIn: ["scheduled", "processing"] } },
    data: {
      paymentSource: "stripe",
      stripeCheckoutSessionId: session.id,
      // The retry still has to claim with no PaymentIntent of its own.
      ...(waitingToRetry
        ? {}
        : {
            stripePaymentIntentId:
              typeof session.payment_intent === "string" ? session.payment_intent : null,
          }),
    },
  });
  if (saved.count === 0) {
    await stripeClient.checkout.sessions.expire(session.id, undefined, {
      stripeAccount: invoice.providerProfile.stripeConnectId,
    });
    return NextResponse.json(
      { error: "This invoice is being paid with the card on file." },
      { status: 409 },
    );
  }

  // Only one open pay-link Checkout per invoice: an autopay claim (the retry,
  // Charge now, or a card update after a failed charge) closes only the stored
  // one, so an older tab must not stay payable next to the card charge.
  if (invoice.stripeCheckoutSessionId && invoice.stripeCheckoutSessionId !== session.id) {
    try {
      await stripeClient.checkout.sessions.expire(invoice.stripeCheckoutSessionId, undefined, {
        stripeAccount: invoice.providerProfile.stripeConnectId,
      });
    } catch {
      // Already complete or expired: nothing left open.
    }
  }

  return NextResponse.json({ url: session.url });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const sessionId = request.nextUrl.searchParams.get("session_id");

  if (!sessionId) {
    return NextResponse.json({ error: "session_id is required" }, { status: 400 });
  }

  const invoice = await getInvoiceForPayment(token);
  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }
  if (!invoice.providerProfile.stripeConnectId) {
    return NextResponse.json(
      { error: "Provider has not finished Stripe onboarding" },
      { status: 400 },
    );
  }

  const session = await stripeClient.checkout.sessions.retrieve(
    sessionId,
    {},
    { stripeAccount: invoice.providerProfile.stripeConnectId },
  );

  const result = await reconcileInvoiceCheckoutSession(session);
  const uiStatus = fieldPaymentStatusFromCheckoutSession(session);

  if (result.status === "paid") {
    return NextResponse.json({ status: "paid", uiStatus: "paid" as const });
  }
  if (result.status === "processing" || uiStatus === "processing") {
    return NextResponse.json({ status: "processing", uiStatus: "processing" as const });
  }
  return NextResponse.json({
    status: "pending",
    uiStatus: uiStatus === "waiting" ? "waiting" : "pending",
  });
}
