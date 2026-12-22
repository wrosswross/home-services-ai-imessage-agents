// The owner's public booking link and QR image, only while the page is live.
//
// SAFETY RULE (same as provider-data.ts): filtered to provider_profile_id =
// tenantId; tagged-template SQL only.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { buildBookingPageQrUrl, buildBookingUrl } from "@/lib/provider/storefront-url";

type LiveFields = {
  slug: string | null;
  storefront_enabled: boolean;
  is_minor: boolean;
  is_publicly_visible: boolean;
  parent_link_status: string | null;
};

/** A minor's page is only public once a parent approves it (records side rule). */
export function isBookingPageLive(r: LiveFields): boolean {
  if (!r.slug || !r.storefront_enabled) return false;
  if (!r.is_minor) return true;
  return r.is_publicly_visible && r.parent_link_status === "approved";
}

export type LiveBookingPage = {
  businessName: string | null;
  bookingUrl: string;
  qrImageUrl: string;
};

/** The owner's booking link and QR, or null while the page is not live. */
export async function getLiveBookingPage(tenantId: string): Promise<LiveBookingPage | null> {
  const rows = await prisma.$queryRaw<Array<LiveFields & { business_name: string | null }>>(Prisma.sql`
    SELECT pp.business_name, pp.slug, pp.storefront_enabled, pp.is_publicly_visible,
           u.is_minor, pl.status AS parent_link_status
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    LEFT JOIN public.parent_links pl ON pl.minor_user_id = u.id
    WHERE pp.id = ${tenantId}::uuid
    LIMIT 1
  `);
  const r = rows[0];
  if (!r) return null;
  const live = isBookingPageLive(r);
  const bookingUrl = live ? buildBookingUrl(r.slug) : null;
  const qrImageUrl = live ? buildBookingPageQrUrl(r.slug) : null;
  if (!bookingUrl || !qrImageUrl) return null;
  return { businessName: r.business_name?.trim() || null, bookingUrl, qrImageUrl };
}
