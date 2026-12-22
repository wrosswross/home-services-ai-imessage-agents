import { prisma } from "@/records/lib/prisma";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";

// Split a free-form customer name into first/last for a shadow User row.
// `lastName` is required (non-null) in the schema, so it falls back to "".
export function splitCustomerName(name: string): { firstName: string; lastName: string } {
  const trimmed = name.trim();
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx === -1) return { firstName: trimmed, lastName: "" };
  return {
    firstName: trimmed.slice(0, spaceIdx),
    lastName: trimmed.slice(spaceIdx + 1).trim(),
  };
}

/**
 * Q8 (locked decision): make sure a quote can be linked to a CustomerProfile so the
 * homeowner can later book the accepted quote WITHOUT first creating an account.
 *
 * This mirrors the resolution logic W2 implemented inline in
 * `src/app/api/quotes/route.ts` (kept byte-for-byte compatible so behaviour does
 * not diverge between quote-create and public booking). Resolution order:
 *  1. An explicit `customerProfileId` wins.
 *  2. If we can match an existing User by email/phone, reuse (or lazily create)
 *     their CustomerProfile. This is what makes it idempotent; a profile already
 *     existing for that phone/email is reused instead of duplicated.
 *  3. Otherwise, if we have BOTH an email and a phone (both required + unique on
 *     User), create a shadow User + CustomerProfile and copy the address onto it.
 *  4. If we don't have enough to safely identify/create a user, return null and
 *     leave the caller to proceed unlinked.
 *
 * This never throws: any failure degrades to `null`.
 */
export async function resolveCustomerProfileId(input: {
  customerProfileId?: string | null;
  customerName: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
}): Promise<string | null> {
  if (input.customerProfileId) return input.customerProfileId;

  const email = input.customerEmail?.trim().toLowerCase() || null;
  // Strict, comms-parity normalization: this is the phone that ends up on
  // `public.users.phone`, which comms reads directly for actor identity, so
  // it must match what comms' own normalizer would produce for the same
  // input (see src/lib/auth/phone.ts). A phone that fails strict validation
  // is treated as absent rather than blocking resolution; this function
  // never throws, per its contract.
  const phone = input.customerPhone ? tryNormalizePhoneStrict(input.customerPhone) : null;
  if (!email && !phone) return null;

  try {
    const orFilters: Array<{ email: string } | { phone: string }> = [];
    if (email) orFilters.push({ email });
    if (phone) orFilters.push({ phone });

    const existingUser = await prisma.user.findFirst({
      where: { OR: orFilters },
      select: { id: true, customerProfile: { select: { id: true } } },
    });

    if (existingUser) {
      if (existingUser.customerProfile) return existingUser.customerProfile.id;
      const profile = await prisma.customerProfile.create({
        data: {
          userId: existingUser.id,
          addressLine1: input.customerAddress?.trim() || null,
        },
        select: { id: true },
      });
      return profile.id;
    }

    // No existing user: we can only mint a shadow account if both unique
    // identifiers are present (email + phone are NOT NULL + unique on User).
    if (!email || !phone) return null;

    const { firstName, lastName } = splitCustomerName(input.customerName);
    const user = await prisma.user.create({
      data: {
        email,
        phone,
        firstName,
        lastName,
        customerProfile: {
          create: { addressLine1: input.customerAddress?.trim() || null },
        },
      },
      select: { customerProfile: { select: { id: true } } },
    });
    return user.customerProfile?.id ?? null;
  } catch {
    // Lost a uniqueness race (or similar): try once more to find the profile.
    try {
      const orFilters: Array<{ email: string } | { phone: string }> = [];
      if (email) orFilters.push({ email });
      if (phone) orFilters.push({ phone });
      const retry = await prisma.user.findFirst({
        where: { OR: orFilters },
        select: { customerProfile: { select: { id: true } } },
      });
      return retry?.customerProfile?.id ?? null;
    } catch {
      return null;
    }
  }
}
