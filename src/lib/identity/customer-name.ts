import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export function splitCustomerDisplayName(
  displayName: string | null,
): { firstName: string | null; lastName: string | null } {
  const parts = displayName?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (parts.length === 0) return { firstName: null, lastName: null };
  return {
    firstName: parts[0] ?? null,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
  };
}

async function loadCrmName(opts: {
  tenantId: string;
  phoneE164: string | null;
  email: string | null;
}): Promise<string | null> {
  if (!opts.phoneE164 && !opts.email) return null;

  const rows = await prisma.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    SELECT name
    FROM public.customers
    WHERE provider_profile_id = ${opts.tenantId}::uuid
      AND (
        (
          ${opts.phoneE164}::text IS NOT NULL
          AND RIGHT(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10)
            = RIGHT(regexp_replace(${opts.phoneE164}, '[^0-9]', '', 'g'), 10)
        )
        OR (
          ${opts.email}::text IS NOT NULL
          AND LOWER(email) = LOWER(${opts.email})
        )
      )
    ORDER BY updated_at DESC
    LIMIT 1
  `);
  return rows[0]?.name?.trim() || null;
}

export async function resolveTenantCustomerName(opts: {
  tenantId: string;
  actorId: string;
}): Promise<string | null> {
  const actor = await prisma.actor.findUnique({
    where: { id: opts.actorId },
    select: {
      firstName: true,
      lastName: true,
      phoneE164: true,
      email: true,
    },
  });
  if (!actor) return null;

  const actorName = [actor.firstName, actor.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (actorName) return actorName;

  return loadCrmName({
    tenantId: opts.tenantId,
    phoneE164: actor.phoneE164,
    email: actor.email,
  });
}

export async function resolveTenantCustomerNameByPhone(opts: {
  tenantId: string;
  phoneE164: string;
}): Promise<string | null> {
  return loadCrmName({
    tenantId: opts.tenantId,
    phoneE164: opts.phoneE164,
    email: null,
  });
}
