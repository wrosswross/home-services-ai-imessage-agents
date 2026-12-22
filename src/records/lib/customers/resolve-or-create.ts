import { prisma } from "@/records/lib/prisma";
import type { Prisma } from "@/records/db/client";

import { phoneForColumn, zipForColumn } from "@/records/lib/customers/contact-fields";

export interface ResolveOrCreateCustomerInput {
  providerProfileId: string;
  customerId?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /**
   * The activity is a lead (a form, a lead ad): a row created here is
   * lead-only, hidden from the Customers list until they book. An existing
   * row is never changed.
   */
  leadOnly?: boolean;
}

/**
 * Safely links new activity to CRM. Existing provider-owned rows win by ID,
 * then normalized phone/email. Enrichment only fills blank fields.
 *
 * Callers pass what a stranger or an owner typed (lead ads, public forms,
 * quotes, imports). The phone and ZIP are kept as before when they fit their
 * columns and dropped only when they don't: one bad field must never fail the
 * insert.
 */
export async function resolveOrCreateCustomer(
  input: ResolveOrCreateCustomerInput,
): Promise<string | null> {
  const email = input.email?.trim().toLowerCase() || null;
  const phone = phoneForColumn(input.phone);
  const addressLine1 = input.addressLine1?.trim() || null;
  const city = input.city?.trim() || null;
  const state = input.state?.trim() || null;
  const zip = zipForColumn(input.zip);

  const contactFilters: Prisma.CustomerWhereInput[] = [];
  if (phone) {
    const digits = phone.replace(/\D/g, "");
    contactFilters.push({ phone });
    if (digits.length >= 10) contactFilters.push({ phone: { endsWith: digits.slice(-10) } });
  }
  if (email) contactFilters.push({ email: { equals: email, mode: "insensitive" } });

  const existing = input.customerId
    ? await prisma.customer.findFirst({
        where: { id: input.customerId, providerProfileId: input.providerProfileId },
        select: {
          id: true,
          email: true,
          phone: true,
          addressLine1: true,
          city: true,
          state: true,
          zip: true,
          latitude: true,
          longitude: true,
        },
      })
    : contactFilters.length > 0
      ? await prisma.customer.findFirst({
          where: { providerProfileId: input.providerProfileId, OR: contactFilters },
          select: {
            id: true,
            email: true,
            phone: true,
            addressLine1: true,
            city: true,
            state: true,
            zip: true,
            latitude: true,
            longitude: true,
          },
        })
      : null;

  if (existing) {
    const enrich = {
      email: existing.email?.trim() ? undefined : email,
      phone: existing.phone?.trim() ? undefined : phone,
      addressLine1: existing.addressLine1?.trim() ? undefined : addressLine1,
      city: existing.city?.trim() ? undefined : city,
      state: existing.state?.trim() ? undefined : state,
      zip: existing.zip?.trim() ? undefined : zip,
      latitude: existing.latitude == null ? input.latitude : undefined,
      longitude: existing.longitude == null ? input.longitude : undefined,
    };
    if (Object.values(enrich).some((value) => value !== undefined && value !== null)) {
      await prisma.customer.update({ where: { id: existing.id }, data: enrich });
    }
    return existing.id;
  }

  // A name alone is too weak an identity key and would create duplicates.
  if (!email && !phone) return null;

  const created = await prisma.customer.create({
    data: {
      providerProfileId: input.providerProfileId,
      name: input.name.trim() || "Customer",
      email,
      phone,
      addressLine1,
      city,
      state,
      zip,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      ...(input.leadOnly ? { leadOnly: true } : {}),
    },
    select: { id: true },
  });
  return created.id;
}
