import { Prisma } from "@prisma/client";

import type { CustomerCommunicationControlId } from "@/lib/provider/customer-communication-policy";
import { isCustomerCommunicationEnabled } from "@/lib/provider/customer-communication-policy";
import { prisma } from "@/lib/prisma";

export type CustomerCommunicationOverrideValue = boolean | null;

export type ResolvedCustomerCommunication = {
  enabled: boolean;
  bodyOverride: string | null;
};

/** Resolve both delivery enablement and an optional persisted body override. */
export async function resolveCustomerCommunicationForBooking(opts: {
  tenantId: string;
  bookingId: string;
  channelPolicy: unknown;
  controlId: CustomerCommunicationControlId;
}): Promise<ResolvedCustomerCommunication> {
  const rows = await prisma.$queryRaw<
    Array<{ customer_id: string | null }>
  >(Prisma.sql`
    SELECT COALESCE(customer_id, customer_profile_id) AS customer_id
    FROM public.bookings
    WHERE id = ${opts.bookingId}::uuid
      AND provider_profile_id = ${opts.tenantId}::uuid
    LIMIT 1
  `);
  if (rows.length === 0) {
    return { enabled: false, bodyOverride: null };
  }
  const customerId = rows[0]?.customer_id ?? null;
  if (!customerId) {
    return {
      enabled: isCustomerCommunicationEnabled(opts.channelPolicy, opts.controlId),
      bodyOverride: null,
    };
  }
  const override = await prisma.customerCommunicationOverride.findUnique({
    where: {
      tenantId_customerId_controlId: {
        tenantId: opts.tenantId,
        customerId,
        controlId: opts.controlId,
      },
    },
    select: { enabled: true, bodyOverride: true },
  });
  return {
    enabled:
      override?.enabled ??
      isCustomerCommunicationEnabled(opts.channelPolicy, opts.controlId),
    bodyOverride: override?.bodyOverride?.trim() || null,
  };
}

/** Resolve customer override first, then inherit the provider-level setting. */
export async function isCustomerCommunicationEnabledForCustomer(opts: {
  tenantId: string;
  customerId: string | null;
  channelPolicy: unknown;
  controlId: CustomerCommunicationControlId;
}): Promise<boolean> {
  if (opts.customerId) {
    const override = await prisma.customerCommunicationOverride.findUnique({
      where: {
        tenantId_customerId_controlId: {
          tenantId: opts.tenantId,
          customerId: opts.customerId,
          controlId: opts.controlId,
        },
      },
      select: { enabled: true },
    });
    if (override) return override.enabled;
  }

  return isCustomerCommunicationEnabled(opts.channelPolicy, opts.controlId);
}

/**
 * Resolve a control from a tenant-owned booking. The public booking lookup
 * includes tenantId so one provider can never read another provider's customer.
 */
export async function isCustomerCommunicationEnabledForBooking(opts: {
  tenantId: string;
  bookingId: string;
  channelPolicy: unknown;
  controlId: CustomerCommunicationControlId;
}): Promise<boolean> {
  const resolved = await resolveCustomerCommunicationForBooking(opts);
  return resolved.enabled;
}

/** Persist true/false, or delete the row to restore inherited behavior. */
export async function setCustomerCommunicationOverride(opts: {
  tenantId: string;
  customerId: string;
  controlId: CustomerCommunicationControlId;
  enabled: CustomerCommunicationOverrideValue;
}): Promise<void> {
  const key = {
    tenantId_customerId_controlId: {
      tenantId: opts.tenantId,
      customerId: opts.customerId,
      controlId: opts.controlId,
    },
  };

  if (opts.enabled === null) {
    await prisma.customerCommunicationOverride.deleteMany({
      where: {
        tenantId: opts.tenantId,
        customerId: opts.customerId,
        controlId: opts.controlId,
      },
    });
    return;
  }

  await prisma.customerCommunicationOverride.upsert({
    where: key,
    update: { enabled: opts.enabled },
    create: {
      tenantId: opts.tenantId,
      customerId: opts.customerId,
      controlId: opts.controlId,
      enabled: opts.enabled,
    },
  });
}
