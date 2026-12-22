// Text-first provider onboarding: what a cold provider has told us so far,
// their sample quotes, and the one-time /join link that pre-fills signup.

import { createHash, randomBytes } from "node:crypto";

import type { ProviderSignupDraft, ProspectSampleQuote } from "@prisma/client";

import {
  commsAppBase,
  villageAppBase,
} from "@/lib/documents/document-delivery";
import { prisma } from "@/lib/prisma";

export const SIGNUP_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type SignupServicePrice = {
  name: string;
  /** Integer cents. */
  priceCents: number;
  pricingType?: "flat" | "hourly" | "per_unit" | "starts_at";
  unitLabel?: string | null;
};

export type SignupDraftFields = {
  firstName?: string;
  lastName?: string;
  businessName?: string;
  email?: string;
  serviceArea?: string;
  services?: string[];
  /** Prices they texted for their services; Village adds these to the menu at signup. */
  servicePrices?: SignupServicePrice[];
  bio?: string;
};

/**
 * provider_signup_drafts.services holds plain names, or { name, priceCents,
 * pricingType, unitLabel } once a price is known. Village's /join import
 * reads both shapes (village src/lib/join/signup-draft.ts).
 */
type ServiceEntry = string | SignupServicePrice;

const PRICING_TYPES = new Set(["flat", "hourly", "per_unit", "starts_at"]);

function entryName(entry: unknown): string | null {
  if (typeof entry === "string") return entry.trim() || null;
  const name = (entry as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function cleanPrice(p: SignupServicePrice): SignupServicePrice | null {
  const name = typeof p?.name === "string" ? p.name.trim() : "";
  if (!name || typeof p.priceCents !== "number" || !Number.isInteger(p.priceCents) || p.priceCents < 0) {
    return null;
  }
  const pricingType = p.pricingType && PRICING_TYPES.has(p.pricingType) ? p.pricingType : "flat";
  const unitLabel = typeof p.unitLabel === "string" && p.unitLabel.trim() ? p.unitLabel.trim() : null;
  return { name, priceCents: p.priceCents, pricingType, unitLabel };
}

/** Merge names and prices by name (case-insensitive). A price upgrades a plain name. */
function mergeServices(
  existing: unknown,
  names: string[] | undefined,
  prices: SignupServicePrice[] | undefined,
): ServiceEntry[] {
  const merged = new Map<string, ServiceEntry>();
  for (const entry of Array.isArray(existing) ? existing : []) {
    const name = entryName(entry);
    if (name) merged.set(name.toLowerCase(), typeof entry === "string" ? name : (entry as ServiceEntry));
  }
  for (const raw of names ?? []) {
    const name = typeof raw === "string" ? raw.trim() : "";
    if (name && !merged.has(name.toLowerCase())) merged.set(name.toLowerCase(), name);
  }
  for (const raw of prices ?? []) {
    const price = cleanPrice(raw);
    if (price) merged.set(price.name.toLowerCase(), price);
  }
  return [...merged.values()];
}

export type SampleQuoteLineItem = {
  name: string;
  unitPriceCents: number;
  quantity: number;
  unitLabel: string | null;
};

/**
 * Fields the /join form needs from text. Password, 18+, terms, slug stay on
 * the form, and so does their name: asking for it over text reads like a form,
 * so it is saved only when they volunteer it.
 */
export const SIGNUP_FIELDS_FROM_TEXT = [
  "businessName",
  "email",
  "serviceArea",
  "services",
] as const;

export type SignupFieldFromText = (typeof SIGNUP_FIELDS_FROM_TEXT)[number];

export async function getOrCreateSignupDraft(input: {
  phoneE164: string;
  conversationId: string;
}): Promise<ProviderSignupDraft> {
  return prisma.providerSignupDraft.upsert({
    where: { phoneE164: input.phoneE164 },
    create: { phoneE164: input.phoneE164, conversationId: input.conversationId },
    update: {},
  });
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readServices(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(entryName).filter((s): s is string => s !== null)
    : [];
}

/** Services they gave a price for, e.g. "Driveway wash $150". */
export function signupDraftServicePrices(draft: ProviderSignupDraft): SignupServicePrice[] {
  return Array.isArray(draft.services)
    ? draft.services.flatMap((entry) =>
        entry && typeof entry === "object" ? [cleanPrice(entry as SignupServicePrice)].filter((p): p is SignupServicePrice => p !== null) : [],
      )
    : [];
}

/** Merge new details. Blank values never erase what we already have. */
export async function updateSignupDraft(
  draft: ProviderSignupDraft,
  fields: SignupDraftFields,
): Promise<ProviderSignupDraft> {
  const services =
    fields.services || fields.servicePrices
      ? mergeServices(draft.services, fields.services, fields.servicePrices)
      : undefined;
  return prisma.providerSignupDraft.update({
    where: { id: draft.id },
    data: {
      firstName: clean(fields.firstName),
      lastName: clean(fields.lastName),
      businessName: clean(fields.businessName),
      email: clean(fields.email)?.toLowerCase(),
      serviceArea: clean(fields.serviceArea),
      bio: clean(fields.bio),
      ...(services ? { services } : {}),
    },
  });
}

export function missingSignupFields(draft: ProviderSignupDraft): SignupFieldFromText[] {
  return SIGNUP_FIELDS_FROM_TEXT.filter((field) => {
    if (field === "services") return readServices(draft.services).length === 0;
    return !draft[field]?.trim();
  });
}

export function signupDraftServices(draft: ProviderSignupDraft): string[] {
  return readServices(draft.services);
}

export function sampleQuoteTotalCents(lineItems: SampleQuoteLineItem[]): number {
  return lineItems.reduce((sum, li) => sum + li.unitPriceCents * li.quantity, 0);
}

export function buildSampleQuotePdfUrl(token: string): string {
  return `${commsAppBase()}/api/documents/sample-quote/${token}`;
}

/** Shareable sample-quote page in the records side (with its own link preview). */
export function buildSampleQuotePageUrl(token: string): string {
  return `${villageAppBase()}/sample-quote/${token}`;
}

/**
 * The iPhone app's App Store listing. Same link as the records side's landing page and IOS_APP_INSTALL_URL there.
 */
export const IOS_APP_INSTALL_URL = "https://apps.apple.com/app/id0000000000";

/**
 * What a text-first signup brought with them, for their welcome text. Null
 * when this phone never had a signup draft.
 */
export async function loadSignupCarryOver(
  phoneE164: string,
): Promise<{ quoteCustomers: string[]; customerCount: number } | null> {
  const draft = await prisma.providerSignupDraft.findUnique({
    where: { phoneE164 },
    select: {
      sampleQuotes: { select: { customerName: true }, orderBy: { createdAt: "asc" } },
      _count: { select: { customers: true } },
    },
  });
  if (!draft) return null;
  return {
    quoteCustomers: draft.sampleQuotes.map((q) => q.customerName),
    customerCount: draft._count.customers,
  };
}

export async function createSampleQuote(input: {
  draftId: string;
  customerName: string;
  customerAddress?: string | null;
  lineItems: SampleQuoteLineItem[];
  notes?: string | null;
}): Promise<ProspectSampleQuote> {
  return prisma.prospectSampleQuote.create({
    data: {
      draftId: input.draftId,
      token: randomBytes(16).toString("base64url"),
      customerName: input.customerName.trim(),
      customerAddress: input.customerAddress?.trim() || null,
      lineItems: input.lineItems,
      notes: input.notes?.trim() || null,
    },
  });
}

export function hashSignupToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function buildSignupLinkUrl(token: string): string {
  return `${villageAppBase()}/join/${token}`;
}

/**
 * Issue a fresh one-time /join token. Only the hash is stored; issuing again
 * replaces the previous link.
 */
export async function issueSignupLink(
  draft: ProviderSignupDraft,
  now: Date = new Date(),
): Promise<{ url: string; expiresAt: Date }> {
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + SIGNUP_LINK_TTL_MS);
  await prisma.providerSignupDraft.update({
    where: { id: draft.id },
    data: {
      signupTokenHash: hashSignupToken(token),
      signupTokenExpiresAt: expiresAt,
      signupLinkSentAt: now,
    },
  });
  return { url: buildSignupLinkUrl(token), expiresAt };
}

/**
 * Mark the phone's signup draft claimed once its provider account is
 * provisioned, so the /join link stops working. The token hash stays: the main
 * app's import step looks the draft up by token for its owner.
 */
export async function markSignupDraftClaimed(input: {
  phoneE164: string;
  providerProfileId: string;
  now?: Date;
}): Promise<boolean> {
  const result = await prisma.providerSignupDraft.updateMany({
    where: { phoneE164: input.phoneE164, claimedAt: null },
    data: {
      claimedAt: input.now ?? new Date(),
      claimedProviderProfileId: input.providerProfileId,
    },
  });
  return result.count > 0;
}
