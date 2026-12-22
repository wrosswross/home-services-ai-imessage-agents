// Starting and linking leads. Every way a person asks for work lands here:
// a capture form, a booking request, a Present session, a Meta lead ad, and
// an inbound text (through /api/internal/comms/leads/text). One person has at
// most one open lead: a second inquiry links to the open one instead of
// starting another (a partial unique index backs this up).
//
// Callers treat these as best-effort: a failure here must never cost the
// owner the request itself, so the *Safely wrappers log and return null.

import { Prisma } from "@/records/db/client";
import type { ProviderLeadActor, ProviderLeadSource, ProviderLeadValueKind } from "@/records/db/client";

import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { queueMetaResults } from "@/records/lib/meta/results/queue";
import { prisma } from "@/records/lib/prisma";
import { appendLeadEvent } from "@/records/lib/provider-leads/events";

export interface LeadLinks {
  captureSubmissionId?: string | null;
  bookingId?: string | null;
  quoteId?: string | null;
  serviceAgreementId?: string | null;
  presentationSessionId?: string | null;
}

export interface CaptureLeadInput {
  providerProfileId: string;
  customerId: string;
  source: ProviderLeadSource;
  /**
   * Only start a lead for someone who is not a customer yet: no Customer row
   * before this, or one that only exists because of a lead. Booking requests
   * and texts use this; forms and Present start a lead for anyone.
   */
  newPeopleOnly?: boolean;
  sourceDetail?: string | null;
  utm?: {
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
  };
  referredByCustomerId?: string | null;
  sellerUserId?: string | null;
  serviceSummary?: string | null;
  valueCents?: number | null;
  valueKind?: ProviderLeadValueKind;
  links?: LeadLinks;
  /** What the customer said or asked for, shown as the last move. */
  moveText?: string | null;
  at?: Date;
}

export type CaptureLeadResult = { leadId: string; created: boolean } | null;

const clip = (value: string | null | undefined, max: number): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

/** Only the links the lead does not have yet; never overwrite one. */
function missingLinks(
  current: Required<{ [K in keyof LeadLinks]: string | null }>,
  next: LeadLinks | undefined,
): LeadLinks {
  const out: LeadLinks = {};
  if (!next) return out;
  for (const key of Object.keys(current) as Array<keyof LeadLinks>) {
    if (!current[key] && next[key]) out[key] = next[key];
  }
  return out;
}

const OPEN_LEAD_SELECT = {
  id: true,
  serviceSummary: true,
  valueCents: true,
  captureSubmissionId: true,
  bookingId: true,
  quoteId: true,
  serviceAgreementId: true,
  presentationSessionId: true,
} as const;

/** The person's open lead (not closed, not booked), if any. */
export async function findOpenLead(providerProfileId: string, customerId: string) {
  return prisma.providerLead.findFirst({
    where: { providerProfileId, customerId, outcome: null, bookedAt: null },
    orderBy: { createdAt: "desc" },
    select: OPEN_LEAD_SELECT,
  });
}

async function linkToOpenLead(
  open: NonNullable<Awaited<ReturnType<typeof findOpenLead>>>,
  input: CaptureLeadInput,
): Promise<CaptureLeadResult> {
  const links = missingLinks(
    {
      captureSubmissionId: open.captureSubmissionId,
      bookingId: open.bookingId,
      quoteId: open.quoteId,
      serviceAgreementId: open.serviceAgreementId,
      presentationSessionId: open.presentationSessionId,
    },
    input.links,
  );
  const data: Prisma.ProviderLeadUncheckedUpdateInput = { ...links };
  if (!open.serviceSummary && input.serviceSummary) {
    data.serviceSummary = clip(input.serviceSummary, 200);
  }
  if (open.valueCents == null && input.valueCents != null && input.valueCents > 0) {
    data.valueCents = input.valueCents;
    if (input.valueKind) data.valueKind = input.valueKind;
  }
  const moveText = clip(input.moveText, 300);
  // A text is an event of its own (it can reopen an unresponsive lead and
  // shows in the history). A second form or request just becomes the last move.
  if (moveText && input.source !== "text") {
    data.lastMoveAt = input.at ?? new Date();
    data.lastMoveBy = "customer";
    data.lastMoveText = moveText;
  }
  if (Object.keys(data).length > 0) {
    await prisma.providerLead.update({ where: { id: open.id }, data });
  }
  if (moveText && input.source === "text") {
    await appendLeadEvent({
      providerProfileId: input.providerProfileId,
      leadId: open.id,
      kind: "inbound_text",
      actor: "customer",
      text: moveText,
      at: input.at,
    });
  }
  return { leadId: open.id, created: false };
}

/** Start a lead for this person, or link this inquiry to their open one. */
export async function captureLead(input: CaptureLeadInput): Promise<CaptureLeadResult> {
  const open = await findOpenLead(input.providerProfileId, input.customerId);
  if (open) return linkToOpenLead(open, input);

  if (input.newPeopleOnly) {
    const customer = await prisma.customer.findFirst({
      where: { id: input.customerId, providerProfileId: input.providerProfileId },
      select: { leadOnly: true },
    });
    if (!customer?.leadOnly) return null;
  }

  const at = input.at ?? new Date();
  const moveText = clip(input.moveText, 300);
  try {
    const lead = await prisma.providerLead.create({
      data: {
        providerProfileId: input.providerProfileId,
        customerId: input.customerId,
        source: input.source,
        sourceDetail: clip(input.sourceDetail, 200),
        utmSource: clip(input.utm?.utmSource, 200),
        utmMedium: clip(input.utm?.utmMedium, 200),
        utmCampaign: clip(input.utm?.utmCampaign, 200),
        utmContent: clip(input.utm?.utmContent, 200),
        utmTerm: clip(input.utm?.utmTerm, 200),
        referredByCustomerId: input.referredByCustomerId ?? null,
        sellerUserId: input.sellerUserId ?? null,
        serviceSummary: clip(input.serviceSummary, 200),
        valueCents: input.valueCents != null && input.valueCents > 0 ? input.valueCents : null,
        valueKind: input.valueKind ?? "one_time",
        lastMoveAt: at,
        lastMoveBy: "customer",
        lastMoveText: moveText,
        captureSubmissionId: input.links?.captureSubmissionId ?? null,
        bookingId: input.links?.bookingId ?? null,
        quoteId: input.links?.quoteId ?? null,
        serviceAgreementId: input.links?.serviceAgreementId ?? null,
        presentationSessionId: input.links?.presentationSessionId ?? null,
        createdAt: at,
        events: {
          create: {
            providerProfileId: input.providerProfileId,
            kind: "created",
            actor: "customer",
            text: moveText,
            at,
          },
        },
      },
      select: { id: true },
    });
    return { leadId: lead.id, created: true };
  } catch (err) {
    // Two inquiries at once: the other one won the one-open-lead index.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const winner = await findOpenLead(input.providerProfileId, input.customerId);
      if (winner) return linkToOpenLead(winner, input);
    }
    throw err;
  }
}

export async function captureLeadSafely(input: CaptureLeadInput): Promise<CaptureLeadResult> {
  try {
    return await captureLead(input);
  } catch (err) {
    console.error("[provider-leads] capture failed", {
      providerProfileId: input.providerProfileId,
      source: input.source,
      err,
    });
    return null;
  }
}

/** Phone match within one provider, E.164 or the last 10 digits. */
export async function findCustomerByPhone(
  providerProfileId: string,
  rawPhone: string,
): Promise<{ id: string; leadOnly: boolean } | null> {
  const phone = tryNormalizePhoneStrict(rawPhone) ?? rawPhone.trim();
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return prisma.customer.findFirst({
    where: {
      providerProfileId,
      OR: [{ phone }, ...(digits.length >= 10 ? [{ phone: { endsWith: digits.slice(-10) } }] : [])],
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, leadOnly: true },
  });
}

/**
 * The customer for a new person reaching out by phone number: the existing
 * row when there is one, else a new lead-only row (hidden from the Customers
 * list until they book).
 */
export async function findOrCreateLeadCustomer(input: {
  providerProfileId: string;
  phone: string;
  name?: string | null;
  email?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): Promise<{ id: string; created: boolean; leadOnly: boolean }> {
  const existing = await findCustomerByPhone(input.providerProfileId, input.phone);
  if (existing) return { ...existing, created: false };
  const created = await prisma.customer.create({
    data: {
      providerProfileId: input.providerProfileId,
      name: clip(input.name, 100) ?? "Customer",
      phone: tryNormalizePhoneStrict(input.phone) ?? input.phone.trim(),
      email: clip(input.email, 255)?.toLowerCase() ?? null,
      addressLine1: clip(input.addressLine1, 200),
      city: clip(input.city, 100),
      state: clip(input.state, 40),
      zip: clip(input.zip, 10),
      leadOnly: true,
    },
    select: { id: true },
  });
  return { id: created.id, created: true, leadOnly: true };
}

/**
 * A storefront booking or quote request. Starts a lead only for a new person
 * (spec decision 2): a returning customer's request is just a job request.
 * Links the request to the customer so the Customers list can tell it apart.
 */
export async function captureBookingRequestLead(input: {
  providerProfileId: string;
  bookingId: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  serviceName: string;
  valueCents: number | null;
  notes?: string | null;
  utm?: CaptureLeadInput["utm"];
}): Promise<CaptureLeadResult> {
  const customer = await findOrCreateLeadCustomer({
    providerProfileId: input.providerProfileId,
    phone: input.customerPhone,
    name: input.customerName,
    email: input.customerEmail,
    addressLine1: input.addressLine1,
    city: input.city,
    state: input.state,
    zip: input.zip,
  });
  if (customer.leadOnly) {
    await prisma.booking.updateMany({
      where: { id: input.bookingId, providerProfileId: input.providerProfileId, customerId: null },
      data: { customerId: customer.id },
    });
  }
  return captureLead({
    providerProfileId: input.providerProfileId,
    customerId: customer.id,
    source: "booking_request",
    newPeopleOnly: true,
    serviceSummary: input.serviceName,
    valueCents: input.valueCents,
    links: { bookingId: input.bookingId },
    moveText: input.notes?.trim() || `Asked for ${input.serviceName}`,
    utm: input.utm,
  });
}

/**
 * Something this person booked: a confirmed booking, an accepted quote or a
 * signed plan. The customer stops being lead-only, and their open lead (or
 * the lead that holds this booking) is marked booked and linked.
 */
export async function noteLeadBooked(input: {
  providerProfileId: string;
  customerId?: string | null;
  bookingId?: string | null;
  quoteId?: string | null;
  serviceAgreementId?: string | null;
  at?: Date;
}): Promise<void> {
  const at = input.at ?? new Date();
  const select = {
    id: true,
    customerId: true,
    bookedAt: true,
    bookingId: true,
    quoteId: true,
    serviceAgreementId: true,
  } as const;
  // The lead holding this booking, else the person's latest lead. A closed
  // lead counts too: a booking after a close reopens it as Booked, the same
  // rule as src/lib/provider-leads/stage.ts.
  const byBooking = input.bookingId
    ? await prisma.providerLead.findFirst({
        where: { providerProfileId: input.providerProfileId, bookingId: input.bookingId },
        orderBy: { createdAt: "desc" },
        select,
      })
    : null;
  const lead =
    byBooking ??
    (input.customerId
      ? await prisma.providerLead.findFirst({
          where: { providerProfileId: input.providerProfileId, customerId: input.customerId },
          orderBy: { createdAt: "desc" },
          select,
        })
      : null);

  const customerId = input.customerId ?? lead?.customerId ?? null;
  if (customerId) {
    await prisma.customer.updateMany({
      where: { id: customerId, providerProfileId: input.providerProfileId, leadOnly: true },
      data: { leadOnly: false },
    });
  }
  if (!lead || lead.bookedAt) return;

  await prisma.providerLead.update({
    where: { id: lead.id },
    data: {
      bookedAt: at,
      // A booking reopens a closed lead: the customer did book.
      outcome: null,
      outcomeReason: null,
      outcomeAt: null,
      ...(!lead.bookingId && input.bookingId ? { bookingId: input.bookingId } : {}),
      ...(!lead.quoteId && input.quoteId ? { quoteId: input.quoteId } : {}),
      ...(!lead.serviceAgreementId && input.serviceAgreementId
        ? { serviceAgreementId: input.serviceAgreementId }
        : {}),
    },
  });
  // A lead from a Meta ad sends Schedule. Never throws.
  await queueMetaResults(input.providerProfileId, "booked");
}

export async function noteLeadBookedSafely(
  input: Parameters<typeof noteLeadBooked>[0],
): Promise<void> {
  try {
    await noteLeadBooked(input);
  } catch (err) {
    console.error("[provider-leads] booked note failed", {
      providerProfileId: input.providerProfileId,
      err,
    });
  }
}

export type { ProviderLeadActor };
