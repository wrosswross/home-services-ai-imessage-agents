// The phone to text about a booking, tenant-scoped.
//
// Reads the booking's own free-text phone first, then the linked CRM customer,
// then the homeowner's Village account. Shared by the booking.created Inngest
// path and the agent's send_calendar_invite path so both text the same number.

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";

export async function loadBookingCustomerPhone(
  tenantId: string,
  bookingId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ phone: string | null }>>(Prisma.sql`
    SELECT COALESCE(b.customer_phone, c.phone, u.phone) AS phone
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    WHERE b.id = ${bookingId}::uuid
      AND b.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  return rows[0]?.phone ? tryNormalizePhone(rows[0].phone) : null;
}
