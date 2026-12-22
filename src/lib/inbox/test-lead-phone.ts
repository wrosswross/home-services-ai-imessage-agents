// Test leads: a lead from a phone number on a Village
// account is someone at Village (or an owner) trying the form. It never
// counts for the owner, never reaches Vinny's tools or the daily digest, and
// closes itself once its requested time passes.
//
// One exception, decided with the founder: the number belongs to a real customer of
// this business. Every form fill writes a public.customers row before comms
// hears about it, so "has a customers row" proves nothing. A real customer is
// one with a finished job or a paid invoice at this business.

import { Prisma } from "@prisma/client";

import { env } from "@/lib/env";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/** Both digit forms a US number is stored in across public.* ("1404..." and "404..."). */
export function phoneDigitVariants(phoneE164: string): string[] {
  const digits = phoneE164.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return [digits, digits.slice(1)];
  }
  return [digits];
}

/** Numbers in INTERNAL_TEST_PHONES, normalized to E.164. */
export function internalTestPhones(raw: string | undefined = env.INTERNAL_TEST_PHONES): Set<string> {
  const out = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const normalized = tryNormalizePhone(part.trim());
    if (normalized) out.add(normalized);
  }
  return out;
}

// A finished job: done, confirmed done, or paid out. Leaning toward "real"
// is the safe side; a real lead must never be hidden.
const REAL_JOB_STATUSES = ["completed", "confirmed", "paid_out"];

/**
 * True when a storefront lead from this number is a test lead for this
 * business. Fails open (false): a lookup error must never hide a real lead.
 */
export async function isTestLeadPhone(
  tenantId: string,
  phoneE164: string,
): Promise<boolean> {
  if (internalTestPhones().has(phoneE164)) return true;

  const variants = phoneDigitVariants(phoneE164);
  if (variants.length === 0 || variants[0] === "") return false;

  try {
    const rows = await prisma.$queryRaw<
      Array<{ is_account: boolean; is_real_customer: boolean }>
    >(Prisma.sql`
      SELECT
        EXISTS (
          SELECT 1 FROM public.users u
          WHERE regexp_replace(u.phone, '\\D', '', 'g') IN (${Prisma.join(variants)})
        ) AS is_account,
        (
          EXISTS (
            SELECT 1 FROM public.bookings b
            LEFT JOIN public.customers c ON c.id = b.customer_id
            WHERE b.provider_profile_id = ${tenantId}::uuid
              AND b.status::text IN (${Prisma.join(REAL_JOB_STATUSES)})
              AND (
                regexp_replace(c.phone, '\\D', '', 'g') IN (${Prisma.join(variants)})
                OR regexp_replace(b.customer_phone, '\\D', '', 'g') IN (${Prisma.join(variants)})
              )
          )
          OR EXISTS (
            SELECT 1 FROM public.invoices i
            JOIN public.customers c ON c.id = i.customer_id
            WHERE i.provider_profile_id = ${tenantId}::uuid
              AND i.status::text = 'paid'
              AND regexp_replace(c.phone, '\\D', '', 'g') IN (${Prisma.join(variants)})
          )
        ) AS is_real_customer
    `);
    const row = rows[0];
    return Boolean(row?.is_account) && !row?.is_real_customer;
  } catch (err) {
    logger.warn("test_lead_phone.lookup_failed", { tenantId, err: String(err) });
    return false;
  }
}
