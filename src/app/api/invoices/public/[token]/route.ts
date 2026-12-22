import { prisma } from "@/records/lib/prisma";
import { NextResponse, type NextRequest } from "next/server";
import { applyRateLimit } from "@/records/lib/rate-limit";
import { createClient } from "@/records/lib/supabase/server";
import { resolvePhotoUrl } from "@/records/lib/storage/resolve-photo-url";
import { providerDisplayName } from "@/records/lib/provider/display-name";
import { resolvePayoutsReady } from "@/records/lib/stripe/payouts-ready";
import { isPreviewRequest, recordPublicDocumentView } from "@/records/lib/documents/public-view";
import { isAutopayChargePending } from "@/records/lib/autopay/charge-pending";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const limited = applyRateLimit(_request, "public-invoice", 30, 60_000);
  if (limited) return limited;

  const { token } = await params;

  const invoice = await prisma.invoice.findUnique({
    where: { token },
    include: {
      lineItems: { orderBy: { sortOrder: "asc" } },
      photos: { orderBy: { sortOrder: "asc" } },
      providerProfile: {
        select: {
          profilePhotoUrl: true,
          slug: true,
          storefrontEnabled: true,
          stripeConnectId: true,
          payoutsReadyAt: true,
          offPlatformPaymentNote: true,
          userId: true,
          businessName: true,
          timezone: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });

  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  const {
    data: { user: viewer },
  } = await (await createClient()).auth.getUser();
  const isOwner = Boolean(viewer && viewer.id === invoice.providerProfile.userId);

  // The owner (signed in, or on a ?preview=1 link) is not a customer view.
  // A customer opening a draft the owner shared counts it as sent.
  const preview = isPreviewRequest(_request.url);
  const view = await recordPublicDocumentView({
    kind: "invoice",
    document: invoice,
    providerUserId: invoice.providerProfile.userId,
    isOwner,
    preview,
  });

  // Customer-facing documents carry the business name, not the owner's name.
  const providerName = providerDisplayName({
    businessName: invoice.providerProfile.businessName,
    firstName: invoice.providerProfile.user.firstName,
    lastName: invoice.providerProfile.user.lastName,
  });

  // Stored photo URLs are Supabase signed URLs that can expire (older rows
  // used a short TTL). The viewer here is an anonymous homeowner, so re-sign
  // on read to auto-heal legacy rows instead of showing a broken image.
  // Card checkout needs Stripe to have turned card payments on, not just an
  // account that was started: same signal as the owner's send gate.
  const [providerPhotoUrl, photos, canPayOnline] = await Promise.all([
    resolvePhotoUrl(invoice.providerProfile.profilePhotoUrl),
    Promise.all(
      invoice.photos.map(async (p) => ({
        id: p.id,
        fileUrl: (await resolvePhotoUrl(p.fileUrl)) ?? p.fileUrl,
        fileName: p.fileName,
        caption: p.caption,
        sortOrder: p.sortOrder,
      })),
    ),
    resolvePayoutsReady(invoice.providerProfile),
  ]);

  return NextResponse.json({
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    providerName,
    providerTimeZone: invoice.providerProfile.timezone ?? null,
    providerPhotoUrl,
    providerStorefrontSlug: invoice.providerProfile.storefrontEnabled
      ? invoice.providerProfile.slug
      : null,
    customerName: invoice.customerName,
    customerEmail: invoice.customerEmail,
    customerAddress: invoice.customerAddress,
    status: view.status,
    canPayOnline,
    // The plan visit is being charged to the saved card: no tip, no Pay.
    autopayPending: isAutopayChargePending(invoice),
    // Shown instead of a Pay button while card payments are not set up.
    paymentNote: canPayOnline
      ? null
      : invoice.providerProfile.offPlatformPaymentNote?.trim() || null,
    isOwner,
    isPreview: preview && !isOwner,
    subtotalCents: invoice.subtotalCents,
    serviceFeeCents: invoice.serviceFeeCents,
    totalCents: invoice.totalCents,
    tipCents: invoice.tipCents,
    notes: invoice.notes,
    sentAt: view.sentAt,
    viewedAt: view.viewedAt,
    dueAt: invoice.dueAt,
    paidAt: invoice.paidAt,
    createdAt: invoice.createdAt,
    lineItems: invoice.lineItems.map((li) => ({
      id: li.id,
      type: li.type,
      name: li.name,
      description: li.description,
      unitPriceCents: li.unitPriceCents,
      quantity: li.quantity,
      unitLabel: li.unitLabel,
      lineTotalCents: li.lineTotalCents,
      sortOrder: li.sortOrder,
      parentLineItemId: li.parentLineItemId,
    })),
    photos,
  });
}
