// Which identifiers to match a customer's bookings on.
//
// Scoping to customer_profile_id alone is too narrow: most residential
// customers never have a Village account, and Village's own agent-created jobs
// carry a CRM id, a name, and a phone instead. That is why "tell Avery I'm on my
// way" answered "no active booking found" for a job Village had just booked.

import type { CustomerRecord } from "@/lib/provider/provider-data";

export type CustomerBookingIdentifiers = {
  customerProfileId?: string | null;
  crmCustomerId?: string | null;
  phone?: string | null;
  name?: string | null;
};

/** Every identifier a looked-up customer can offer for matching their bookings. */
export function bookingIdentifiersForCustomer(
  c: CustomerRecord,
): CustomerBookingIdentifiers {
  return {
    customerProfileId: c.customerProfileId,
    crmCustomerId: c.crmCustomerId,
    phone: c.phone,
    name: [c.firstName, c.lastName].filter(Boolean).join(" ") || null,
  };
}
