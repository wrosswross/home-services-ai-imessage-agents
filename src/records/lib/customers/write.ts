// Customer create and update, shared by the customer API routes and the MCP write tools.
import { prisma } from "@/records/lib/prisma";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";
import { createCustomerSchema } from "@/records/lib/validations/customer";
import { validateCustomFields } from "@/records/lib/customers/custom-fields";
import { Prisma } from "@/records/db/client";
import { trackServerEvent } from "@/records/lib/posthog/track";
import { isFeatureFlagEnabled } from "@/records/lib/flags/flags";
import { updateCustomerSchema } from "@/records/lib/validations/customer";
import { routeResult, type RouteResult } from "@/records/lib/server/route-result";

export function serializeCustomer(c: {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
  notes: string | null;
  customFields: Prisma.JsonValue;
  referredByCustomerId: string | null;
  referredByLabel: string | null;
}) {
  return {
    id: c.id,
    name: c.name,
    email: c.email,
    phone: c.phone,
    addressLine1: c.addressLine1,
    city: c.city,
    state: c.state,
    zip: c.zip,
    latitude: c.latitude == null ? null : Number(c.latitude),
    longitude: c.longitude == null ? null : Number(c.longitude),
    notes: c.notes,
    customFields: c.customFields,
    referredByCustomerId: c.referredByCustomerId,
    referredByLabel: c.referredByLabel,
  };
}

function asPlainRecord(value: Prisma.JsonValue): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export async function createCustomerForUser(
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as request.json()
  raw: any,
  options: { draftedVia?: string | null } = {},
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({ where: { userId: userId } });
  if (!provider) return routeResult({ error: "Provider profile not found" }, 404);

  const body = raw;
  const parsed = createCustomerSchema.safeParse(body);
  if (!parsed.success) {
    return routeResult({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
  }

  const data = parsed.data;

  const definitions = await prisma.customerFieldDefinition.findMany({
    where: { providerProfileId: provider.id, entityType: "customer" },
  });

  const customFieldsResult = validateCustomFields(definitions, data.customFields ?? {});
  if (!customFieldsResult.ok) {
    return routeResult({ error: customFieldsResult.error }, 400);
  }

  if (data.referredByCustomerId) {
    const referredBy = await prisma.customer.findFirst({
      where: { id: data.referredByCustomerId, providerProfileId: provider.id },
      select: { id: true },
    });
    if (!referredBy) {
      return routeResult({ error: "Referring customer not found" }, 404);
    }
  }

  const customer = await prisma.customer.create({
    data: {
      providerProfileId: provider.id,
      name: data.name,
      email: data.email ?? null,
      phone: data.phone ?? null,
      addressLine1: data.addressLine1 ?? null,
      city: data.city ?? null,
      state: data.state ?? null,
      zip: data.zip ?? null,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
      notes: data.notes ?? null,
      customFields: customFieldsResult.data as Prisma.InputJsonValue,
      referredByCustomerId: data.referredByCustomerId ?? null,
      referredByLabel: data.referredByLabel ?? null,
      draftedVia: options.draftedVia ?? null,
    },
  });

  await trackServerEvent({
    distinctId: userId,
    event: "customer_created",
    providerProfileId: provider.id,
    properties: {
      customer_id: customer.id,
      source: customer.source,
    },
  });

  const customerCount = isFeatureFlagEnabled("vinny-celebrations")
    ? await prisma.customer.count({
        where: { providerProfileId: provider.id },
      })
    : null;

  return routeResult(
    {
      ...serializeCustomer(customer),
      celebration: customerCount === 1 ? { kind: "first_customer" as const } : null,
    },
    201,
  );
}

export async function updateCustomerForUser(
  userId: string,
  id: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as request.json()
  raw: any,
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({ where: { userId: userId } });
  if (!provider) return routeResult({ error: "Provider profile not found" }, 404);

  const existing = await prisma.customer.findFirst({
    where: { id, providerProfileId: provider.id },
  });
  if (!existing) return routeResult({ error: "Customer not found" }, 404);

  const body = raw;
  const parsed = updateCustomerSchema.safeParse(body);
  if (!parsed.success) {
    return routeResult({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
  }

  const { customFields: incomingCustomFields, ...rest } = parsed.data;

  let customFieldsToPersist: Record<string, unknown> | undefined;
  if (incomingCustomFields !== undefined) {
    const definitions = await prisma.customerFieldDefinition.findMany({
      where: { providerProfileId: provider.id, entityType: "customer" },
    });
    // Merge (not replace): a PATCH only carries the keys the caller is
    // changing; unmentioned existing custom field values must survive.
    const merged = { ...asPlainRecord(existing.customFields), ...incomingCustomFields };
    const result = validateCustomFields(definitions, merged);
    if (!result.ok) {
      return routeResult({ error: result.error }, 400);
    }
    customFieldsToPersist = result.data;
  }

  if (rest.referredByCustomerId) {
    if (rest.referredByCustomerId === id) {
      return routeResult({ error: "A customer cannot be their own referral source" }, 400);
    }
    const referredBy = await prisma.customer.findFirst({
      where: { id: rest.referredByCustomerId, providerProfileId: provider.id },
      select: { id: true },
    });
    if (!referredBy) {
      return routeResult({ error: "Referring customer not found" }, 404);
    }
  }

  // Build the update payload key-by-key so Prisma's Customer*UpdateInput union
  // resolves cleanly (spreading `rest`, whose nullable fields are `T | null`,
  // confuses the checked-vs-unchecked overload selection).
  const updateData: Prisma.CustomerUncheckedUpdateInput = {};
  if (rest.name !== undefined) updateData.name = rest.name;
  if (rest.email !== undefined) updateData.email = rest.email;
  if (rest.phone !== undefined) updateData.phone = rest.phone;
  if (rest.addressLine1 !== undefined) updateData.addressLine1 = rest.addressLine1;
  if (rest.city !== undefined) updateData.city = rest.city;
  if (rest.state !== undefined) updateData.state = rest.state;
  if (rest.zip !== undefined) updateData.zip = rest.zip;
  if (rest.latitude !== undefined) updateData.latitude = rest.latitude;
  if (rest.longitude !== undefined) updateData.longitude = rest.longitude;
  if (rest.notes !== undefined) updateData.notes = rest.notes;
  if (rest.referredByCustomerId !== undefined) {
    updateData.referredByCustomerId = rest.referredByCustomerId;
  }
  if (rest.referredByLabel !== undefined) updateData.referredByLabel = rest.referredByLabel;
  if (customFieldsToPersist !== undefined) {
    updateData.customFields = customFieldsToPersist as Prisma.InputJsonValue;
  }

  const customer = await prisma.customer.update({ where: { id }, data: updateData });

  // Name, email, phone or address: QuickBooks follows (only once the owner
  // started sending, and only for customers Village made or matched).
  if (
    ["name", "email", "phone", "addressLine1", "city", "state", "zip"].some((k) => k in updateData)
  ) {
    await queueQuickBooksSync(provider.id, "customer_edited");
  }

  return routeResult(serializeCustomer(customer), 200);
}
