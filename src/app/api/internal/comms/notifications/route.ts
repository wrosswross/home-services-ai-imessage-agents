// Comms → Village notification + APNs. The messaging side must not hold APNs
// credentials; it signs with COMMS_INTERNAL_SECRET and Village runs
// createNotification (in-app row + lock-screen push).

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { NotificationType, Prisma } from "@/records/db/client";
import {
  INTERNAL_SIGNATURE_HEADER,
  INTERNAL_TENANT_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  verifyInternalSignature,
} from "@/records/lib/comms/internal-signature";
import { recordInvoicePaid } from "@/records/lib/invoices/record-invoice-paid";
import { createNotification } from "@/records/lib/notifications";
import { prisma } from "@/records/lib/prisma";
import { isFeatureFlagEnabled } from "@/records/lib/flags/flags";

export const runtime = "nodejs";

// The messaging side's house tenant (src/lib/constants.ts). Repeated here
// because the records side imports nothing from the messaging side.
const VILLAGE_HOUSE_TENANT_ID = "00000000-0000-0000-0000-000000000000";

const NOTIFICATION_TYPES = [
  "message_received",
  "invoice_paid",
  "review_received",
  "quote_accepted",
  "quote_declined",
] as const satisfies readonly NotificationType[];

const bodySchema = z.object({
  type: z.enum(NOTIFICATION_TYPES),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(500),
  data: z.record(z.string(), z.unknown()).optional(),
  dedupKey: z.string().min(1).max(200).optional(),
  pushOnCreate: z.boolean().optional(),
});

function getInternalSecret(): string | null {
  const secret = process.env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

export async function POST(request: NextRequest) {
  const secret = getInternalSecret();
  if (!secret) {
    return NextResponse.json({ error: "Internal notify is not configured" }, { status: 503 });
  }

  const tenantId = request.headers.get(INTERNAL_TENANT_HEADER);
  const ok = verifyInternalSignature({
    secret,
    timestamp: request.headers.get(INTERNAL_TIMESTAMP_HEADER),
    signature: request.headers.get(INTERNAL_SIGNATURE_HEADER),
    tenantId,
  });
  if (!ok || !tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (tenantId === VILLAGE_HOUSE_TENANT_ID) {
    return NextResponse.json({ skipped: true, reason: "house_tenant" });
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const profile = await prisma.providerProfile.findUnique({
    where: { id: tenantId },
    select: { userId: true },
  });
  if (!profile) {
    return NextResponse.json({ error: "Unknown tenant" }, { status: 404 });
  }

  if (parsed.data.type === "invoice_paid") {
    const invoiceId = parsed.data.data?.invoice_id;
    if (typeof invoiceId === "string") {
      const notification = await recordInvoicePaid(invoiceId, tenantId);
      if (notification) return NextResponse.json({ id: notification.id });
    }
  }

  let notificationData = parsed.data.data as Prisma.InputJsonValue | undefined;
  if (parsed.data.type === "review_received" && isFeatureFlagEnabled("vinny-celebrations")) {
    const reviewId = parsed.data.data?.review_id;
    if (typeof reviewId === "string") {
      const review = await prisma.review.findFirst({
        where: {
          id: reviewId,
          OR: [{ booking: { providerProfileId: tenantId } }, { revieweeUserId: profile.userId }],
        },
        select: { id: true, customerName: true, createdAt: true },
      });
      if (review) {
        const earliest = await prisma.review.findFirst({
          where: {
            OR: [{ booking: { providerProfileId: tenantId } }, { revieweeUserId: profile.userId }],
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true },
        });
        notificationData = {
          ...parsed.data.data,
          ...(earliest?.id === review.id
            ? {
                celebration_kind: "first_review",
                customer_name: review.customerName?.trim() || "A customer",
              }
            : {}),
        } as Prisma.InputJsonValue;
      }
    }
  }

  const notification = await createNotification({
    userId: profile.userId,
    type: parsed.data.type,
    title: parsed.data.title,
    body: parsed.data.body,
    data: notificationData,
    dedupKey: parsed.data.dedupKey,
    pushOnCreate: parsed.data.pushOnCreate,
  });

  return NextResponse.json({ id: notification.id });
}
