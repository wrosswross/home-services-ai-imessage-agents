import type { Prisma } from "@/records/db/client";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { createInitialJobDay } from "@/records/lib/jobs/job-days";
import type { JobDayClockMode } from "@/records/lib/jobs/clock-policy";
import { priceForVisit } from "./pricing";
import { bookingCoordOrZero } from "@/records/lib/address/resolve-booking-coords";
import { initialRenewedThroughSeason, isSeasonal } from "./season-coverage";
import { resolveProviderTimeZone } from "./timezone";
import {
  normalizeAgreementRecurrence,
  type CreateServiceAgreementInput,
  type CreateServiceAgreementResult,
} from "./types";

type TxClient = Prisma.TransactionClient;

export class CreateServiceAgreementError extends Error {
  constructor(
    message: string,
    readonly code: "customer_not_found" | "invalid_input",
  ) {
    super(message);
    this.name = "CreateServiceAgreementError";
  }
}

async function resolveCrmCustomer(
  tx: TxClient,
  input: {
    providerProfileId: string;
    customerId?: string;
    customerName?: string;
    customerPhone?: string;
    customerEmail?: string | null;
    addressLine1?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
  },
): Promise<{ id: string; name: string; phone: string | null; email: string | null }> {
  if (input.customerId) {
    const existing = await tx.customer.findFirst({
      where: {
        id: input.customerId,
        providerProfileId: input.providerProfileId,
      },
      select: { id: true, name: true, phone: true, email: true },
    });
    if (!existing) {
      throw new CreateServiceAgreementError("Customer not found", "customer_not_found");
    }
    return existing;
  }

  const name = input.customerName?.trim();
  if (!name) {
    throw new CreateServiceAgreementError(
      "customerName is required when customerId is omitted",
      "invalid_input",
    );
  }

  const rawPhone = input.customerPhone?.trim() || null;
  const phoneE164 = rawPhone ? (tryNormalizePhoneStrict(rawPhone) ?? rawPhone) : null;
  const email = input.customerEmail?.trim() || null;
  const addressLine1 = input.addressLine1?.trim() || null;
  const city = input.city?.trim() || null;
  const state = input.state?.trim() || null;
  const zip = input.zip?.trim() || null;

  if (phoneE164) {
    const digits = phoneE164.replace(/\D/g, "");
    const matched = await tx.customer.findFirst({
      where: {
        providerProfileId: input.providerProfileId,
        OR: [
          { phone: phoneE164 },
          ...(digits.length >= 10 ? [{ phone: { endsWith: digits.slice(-10) } }] : []),
        ],
      },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        addressLine1: true,
        city: true,
        state: true,
        zip: true,
      },
    });

    if (matched) {
      const updated = await tx.customer.update({
        where: { id: matched.id },
        data: {
          name,
          email: matched.email?.trim() ? matched.email : email,
          phone: phoneE164,
          addressLine1: matched.addressLine1?.trim() ? matched.addressLine1 : addressLine1,
          city: matched.city?.trim() ? matched.city : city,
          state: matched.state?.trim() ? matched.state : state,
          zip: matched.zip?.trim() ? matched.zip : zip,
        },
        select: { id: true, name: true, phone: true, email: true },
      });
      return updated;
    }
  }

  const created = await tx.customer.create({
    data: {
      providerProfileId: input.providerProfileId,
      name,
      email,
      phone: phoneE164,
      addressLine1,
      city,
      state,
      zip,
      source: "manual",
    },
    select: { id: true, name: true, phone: true, email: true },
  });
  return created;
}

/**
 * Create a standing ServiceAgreement: CRM customer → RecurrenceRule →
 * ServiceAgreement (active) → first Booking (accepted).
 */
export async function createServiceAgreement(
  tx: TxClient,
  input: CreateServiceAgreementInput & {
    providerProfileId: string;
    /** Applied only to the first JobDay. Extra days stay inherit. */
    clockMode?: JobDayClockMode;
  },
): Promise<CreateServiceAgreementResult> {
  const addr = input.address ?? {};
  const customer = await resolveCrmCustomer(tx, {
    providerProfileId: input.providerProfileId,
    ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
    ...(input.customerName !== undefined ? { customerName: input.customerName } : {}),
    ...(input.customerPhone !== undefined ? { customerPhone: input.customerPhone } : {}),
    customerEmail: input.customerEmail || null,
    addressLine1: addr.line1 ?? null,
    city: addr.city ?? null,
    state: addr.state ?? null,
    zip: addr.zip ?? null,
  });

  const recurrence = normalizeAgreementRecurrence(input.recurrence);
  const phoneForRule = customer.phone?.trim() || input.customerPhone?.trim() || "";

  const rule = await tx.recurrenceRule.create({
    data: {
      providerProfileId: input.providerProfileId,
      customerPhone: phoneForRule,
      frequency: recurrence.frequency,
      interval: recurrence.interval,
      startDate: new Date(recurrence.startDate),
      endDate: recurrence.endDate ? new Date(recurrence.endDate) : null,
      dayOfWeek: recurrence.dayOfWeek ?? null,
      dayOfMonth: recurrence.dayOfMonth ?? null,
    },
    select: { id: true },
  });

  const now = new Date();
  const scheduledAt = new Date(input.scheduledAt);
  const firstVisitCents = priceForVisit(
    {
      recurringPriceCents: input.recurringPriceCents,
      firstVisitPriceCents: input.firstVisitPriceCents ?? null,
    },
    1,
  );

  // A seasonal plan is good through its first visit's season; the next season
  // needs the customer's yes (renewals). Month math uses the provider's zone,
  // like the generator, so a visit on the 1st near midnight lands correctly.
  const season = {
    startMonth: input.seasonStartMonth ?? null,
    endMonth: input.seasonEndMonth ?? null,
  };
  let renewedThroughSeason: number | null = null;
  if (isSeasonal(season)) {
    const profile = await tx.providerProfile.findUnique({
      where: { id: input.providerProfileId },
      select: { timezone: true },
    });
    renewedThroughSeason = initialRenewedThroughSeason(
      season,
      scheduledAt,
      resolveProviderTimeZone(profile?.timezone),
    );
  }

  const agreement = await tx.serviceAgreement.create({
    data: {
      providerProfileId: input.providerProfileId,
      customerId: customer.id,
      providerServiceId: input.providerServiceId ?? null,
      servicePackageId: input.servicePackageId ?? null,
      status: "active",
      title: input.title?.trim() || null,
      notes: input.notes?.trim() || null,
      recurringPriceCents: input.recurringPriceCents,
      firstVisitPriceCents: input.firstVisitPriceCents ?? null,
      invoicePolicy: "on_complete",
      preferredStartMin: input.preferredStartMin ?? null,
      preferredEndMin: input.preferredEndMin ?? null,
      durationMin: input.durationMin ?? null,
      addressLine1: addr.line1?.trim() || null,
      addressLine2: addr.line2?.trim() || null,
      city: addr.city?.trim() || null,
      state: addr.state?.trim() || null,
      zip: addr.zip?.trim() || null,
      latitude: addr.latitude ?? null,
      longitude: addr.longitude ?? null,
      conversationId: input.conversationId ?? null,
      recurrenceRuleId: rule.id,
      seasonStartMonth: input.seasonStartMonth ?? null,
      seasonEndMonth: input.seasonEndMonth ?? null,
      renewedThroughSeason,
      startedAt: now,
    },
    select: { id: true },
  });

  const booking = await tx.booking.create({
    data: {
      providerProfileId: input.providerProfileId,
      serviceOfferingId: input.serviceOfferingId,
      providerServiceId: input.providerServiceId ?? null,
      status: "accepted",
      scheduledAt,
      estimatedDurationMin: input.durationMin ?? null,
      addressLine1: addr.line1?.trim() || "—",
      addressLine2: addr.line2?.trim() || null,
      city: addr.city?.trim() || "—",
      state: addr.state?.trim() || "—",
      zip: addr.zip?.trim() || "00000",
      latitude: bookingCoordOrZero(addr.latitude ?? null),
      longitude: bookingCoordOrZero(addr.longitude ?? null),
      customerName: customer.name,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      customerNotes: input.customerNotes?.trim() || null,
      quotedAmountCents: firstVisitCents > 0 ? firstVisitCents : null,
      totalChargedCents: firstVisitCents > 0 ? firstVisitCents : null,
      recurrenceRuleId: rule.id,
      serviceAgreementId: agreement.id,
      conversationId: input.conversationId ?? null,
    },
    select: { id: true },
  });

  await createInitialJobDay(tx, {
    bookingId: booking.id,
    providerProfileId: input.providerProfileId,
    startsAt: scheduledAt,
    estimatedDurationMin: input.durationMin ?? null,
    timeLock: "flexible",
    clockMode: input.clockMode ?? "inherit",
  });

  return {
    agreementId: agreement.id,
    bookingId: booking.id,
    recurrenceRuleId: rule.id,
    customerId: customer.id,
  };
}
