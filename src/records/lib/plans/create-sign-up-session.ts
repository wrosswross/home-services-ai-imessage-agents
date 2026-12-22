import type { Prisma } from "@/records/db/client";

import { snapshotCatalogLine } from "@/records/lib/forms/line-item-snapshot";
import {
  defaultFollowThrough,
  EMPTY_OPTION_MEDIA,
  presentationVersionSnapshotSchema,
  type PresentationVersionSnapshot,
} from "@/records/lib/forms/present-snapshot";
import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { generateToken } from "@/records/lib/validations/quote";

import type { PlanOffer } from "./plan-offer";

/**
 * A sign-up session: /p/[token] in sign-up mode.
 * A yes on a quote and Vinny's text after a one-time job
 * both land on the same steps as the door. The session's one option is the
 * plan offered; accepting it creates the ServiceAgreement, and the card step
 * follows.
 */

/** Long enough for a texted link that gets read the next weekend. */
export const SIGN_UP_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type CreateSignUpSessionResult =
  | { ok: true; token: string; url: string; sessionId: string; reused: boolean }
  | { ok: false; reason: "customer_not_found" | "service_not_found" | "no_address" };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function signUpPath(token: string): string {
  return `/p/${token}`;
}

export async function createPlanSignUpSession(input: {
  providerProfileId: string;
  customerId: string;
  providerServiceId: string;
  offer: PlanOffer;
  source: "quote" | "text";
  quoteId?: string | null;
  bookingId?: string | null;
  /**
   * The service address, when it isn't the customer's own (a quote's job
   * address). The plan's visits go here.
   */
  address?: {
    addressLine1: string;
    city: string;
    state: string;
    zip: string;
    latitude: number | null;
    longitude: number | null;
  } | null;
  now?: Date;
}): Promise<CreateSignUpSessionResult> {
  const now = input.now ?? new Date();
  const quoteId = input.quoteId ?? null;
  const bookingId = input.bookingId ?? null;

  // Both reads are scoped to the provider: a caller for one business never
  // builds a sign-up for another business's customer or service.
  const [customer, service] = await Promise.all([
    prisma.customer.findFirst({
      where: { id: input.customerId, providerProfileId: input.providerProfileId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        addressLine1: true,
        city: true,
        state: true,
        zip: true,
        latitude: true,
        longitude: true,
      },
    }),
    prisma.providerService.findFirst({
      where: {
        id: input.providerServiceId,
        providerProfileId: input.providerProfileId,
        deletedAt: null,
      },
      select: { id: true, name: true, description: true, basePriceCents: true, unitLabel: true },
    }),
  ]);
  if (!customer) return { ok: false, reason: "customer_not_found" };
  if (!service) return { ok: false, reason: "service_not_found" };
  const place = input.address ?? {
    addressLine1: customer.addressLine1?.trim() ?? "",
    city: customer.city?.trim() ?? "",
    state: customer.state?.trim() ?? "",
    zip: customer.zip?.trim() ?? "",
    latitude: customer.latitude == null ? null : Number(customer.latitude),
    longitude: customer.longitude == null ? null : Number(customer.longitude),
  };
  const zip = place.zip.trim();
  if (!place.addressLine1.trim() || !place.city.trim() || !place.state.trim() || zip.length < 5) {
    return { ok: false, reason: "no_address" };
  }

  // One open sign-up per quote or per job: a resend or a retried event reuses it.
  const existingKey = quoteId
    ? { path: ["signUp", "quoteId"], equals: quoteId }
    : bookingId
      ? { path: ["signUp", "bookingId"], equals: bookingId }
      : null;
  if (existingKey) {
    const existing = await prisma.presentationSession.findFirst({
      where: {
        providerProfileId: input.providerProfileId,
        customerId: customer.id,
        status: { in: ["started", "opened"] },
        expiresAt: { gt: now },
        version: { snapshot: existingKey as Prisma.JsonFilter<"PresentationTemplateVersion"> },
      },
      select: { id: true, token: true },
      orderBy: { createdAt: "desc" },
    });
    if (existing) {
      return {
        ok: true,
        token: existing.token,
        url: `${getSiteUrl()}${signUpPath(existing.token)}`,
        sessionId: existing.id,
        reused: true,
      };
    }
  }

  const line = snapshotCatalogLine({
    kind: "service",
    referenceId: service.id,
    catalogName: service.name,
    catalogDescription: service.description,
    catalogUnitPriceCents: service.basePriceCents,
    catalogUnitLabel: service.unitLabel,
    quantity: 1,
    unitPriceCents: input.offer.pricePerVisitCents,
  });
  const latitude = place.latitude;
  const longitude = place.longitude;
  const draft: PresentationVersionSnapshot = {
    headline: service.name.slice(0, 120),
    options: [
      {
        customerName: service.name.slice(0, 80),
        comparisonLabel: null,
        recommended: true,
        copy: null,
        items: [line],
        totalCents: line.unitPriceCents,
        media: EMPTY_OPTION_MEDIA,
        plan: {
          frequency: input.offer.frequency,
          seasonStartMonth: input.offer.seasonStartMonth,
          seasonEndMonth: input.offer.seasonEndMonth,
        },
      },
    ],
    followThrough: { ...defaultFollowThrough(), schedule: "none" },
    planTemplateId: null,
    vinnyDraft: null,
    customer: {
      customerId: customer.id,
      name: customer.name.slice(0, 120),
      email: customer.email && EMAIL.test(customer.email) ? customer.email : null,
      phone: customer.phone?.slice(0, 20) ?? null,
      addressLine1: place.addressLine1.trim().slice(0, 200),
      addressLine2: null,
      city: place.city.trim().slice(0, 100),
      state: place.state.trim().slice(0, 40),
      zip: zip.slice(0, 10),
      latitude: latitude != null && Number.isFinite(latitude) ? latitude : null,
      longitude: longitude != null && Number.isFinite(longitude) ? longitude : null,
    },
    signUp: { source: input.source, quoteId, bookingId },
  };
  // Same schema the page reads with, so a session that saves always opens.
  const snapshot = presentationVersionSnapshotSchema.parse(draft);

  const created = await prisma.$transaction(async (tx) => {
    const version = await tx.presentationTemplateVersion.create({
      data: {
        isSynthetic: true,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        publishedAt: now,
      },
      select: { id: true },
    });
    return tx.presentationSession.create({
      data: {
        providerProfileId: input.providerProfileId,
        customerId: customer.id,
        bookingId,
        versionId: version.id,
        token: generateToken(),
        provenance: "followup",
        status: "started",
        expiresAt: new Date(now.getTime() + SIGN_UP_SESSION_TTL_MS),
      },
      select: { id: true, token: true },
    });
  });

  return {
    ok: true,
    token: created.token,
    url: `${getSiteUrl()}${signUpPath(created.token)}`,
    sessionId: created.id,
    reused: false,
  };
}
