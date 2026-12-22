/**
 * Persist a delivery email onto contact records after a successful quote/invoice
 * send so later tools (lookup_customer, calendar invites, reachability) can see it.
 *
 * - Coalesce-updates public.customers.email (never overwrites a different address)
 * - Sets comms.actors.email when the actor (or phone match) has none yet
 */

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type WriteBackCustomerEmailInput = {
  tenantId: string;
  email: string;
  customerName?: string | null;
  customerPhone?: string | null;
  actorId?: string | null;
};

function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return email.includes("@") ? email : null;
}

async function coalesceCrmEmail(
  tenantId: string,
  email: string,
  customerName: string | null,
  customerPhone: string | null,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const normalizedPhone = customerPhone ? tryNormalizePhone(customerPhone) : null;

  if (normalizedPhone) {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.customers SET
        email = COALESCE(NULLIF(email, ''), ${email}),
        updated_at = ${nowIso}::timestamptz
      WHERE provider_profile_id = ${tenantId}::uuid
        AND phone = ${normalizedPhone}
        AND (email IS NULL OR email = '')
    `);
  }

  if (customerName?.trim()) {
    const name = customerName.trim();
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public.customers SET
        email = COALESCE(NULLIF(email, ''), ${email}),
        updated_at = ${nowIso}::timestamptz
      WHERE provider_profile_id = ${tenantId}::uuid
        AND LOWER(name) = LOWER(${name})
        AND (email IS NULL OR email = '')
    `);
  }
}

async function coalesceActorEmail(
  email: string,
  actorId: string | null,
  customerPhone: string | null,
): Promise<void> {
  if (actorId) {
    await prisma.actor.updateMany({
      where: { id: actorId, email: null },
      data: { email },
    });
    return;
  }

  const normalizedPhone = customerPhone ? tryNormalizePhone(customerPhone) : null;
  if (!normalizedPhone) return;

  await prisma.actor.updateMany({
    where: { phoneE164: normalizedPhone, email: null, kind: "homeowner" },
    data: { email },
  });
}

/** Best-effort write-back; never throws to callers. */
export async function writeBackCustomerEmail(
  input: WriteBackCustomerEmailInput,
): Promise<void> {
  const email = normalizeEmail(input.email);
  if (!email) return;

  try {
    await Promise.all([
      coalesceCrmEmail(
        input.tenantId,
        email,
        input.customerName ?? null,
        input.customerPhone ?? null,
      ),
      coalesceActorEmail(email, input.actorId ?? null, input.customerPhone ?? null),
    ]);
  } catch (err) {
    logger.warn("write_back_customer_email.failed", {
      err: String(err),
      tenantId: input.tenantId,
    });
  }
}
