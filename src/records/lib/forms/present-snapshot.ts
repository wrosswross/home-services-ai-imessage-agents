import { z } from "zod";
import { planCadenceSpecSchema, type PlanCadenceSpec } from "@/records/lib/plans/plan-offer";

import { snapshotTotalCents, type CatalogLineSnapshot } from "./line-item-snapshot";
import {
  EMPTY_OPTION_MEDIA,
  sanitizeOptionMedia,
  type PresentationOptionMedia,
} from "./present-option-media";

export type { PresentationOptionMedia, PresentationOptionMediaMode } from "./present-option-media";
export {
  EMPTY_OPTION_MEDIA,
  expectedMediaKeyCount,
  optionMedia,
  photoStorageKeyFromValue,
  sanitizeOptionMedia,
} from "./present-option-media";

export type PresentationFollowThrough = {
  createQuote: boolean;
  schedule: "none" | "optional" | "required";
  invoiceAfterComplete: boolean;
  collectDeposit: boolean;
};

export type PresentationOptionSnapshot = {
  customerName: string;
  comparisonLabel: string | null;
  recommended: boolean;
  copy: string | null;
  items: CatalogLineSnapshot[];
  totalCents: number;
  media?: PresentationOptionMedia;
  /**
   * Set when this option is a plan: how often and
   * the season. The option's total is the price per visit. Accepting it
   * creates a ServiceAgreement. Absent or null: a one-time job.
   */
  plan?: PlanCadenceSpec | null;
};

/**
 * A sign-up session: the /p page for a yes on a quote or Vinny's
 * text after a one-time job. Its one option is the plan offered.
 */
export type PresentationSignUp = {
  source: "quote" | "text";
  quoteId: string | null;
  bookingId: string | null;
};

export type PresentationCustomerSnapshot = {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
  latitude: number | null;
  longitude: number | null;
};

export type PresentationVersionSnapshot = {
  headline: string;
  options: PresentationOptionSnapshot[];
  followThrough: PresentationFollowThrough;
  planTemplateId: string | null;
  vinnyDraft: {
    source: "manual" | "vinny";
    assumptions: string[];
    unresolvedFacts: string[];
  } | null;
  customer: PresentationCustomerSnapshot | null;
  /** Sign-up mode. Absent on every Present the owner builds. */
  signUp?: PresentationSignUp | null;
  /** Draft-only. Stripped on publish so customer snapshots stay unchanged. */
  expiresAfterDays?: number | null;
};

export const catalogLineSnapshotSchema = z.object({
  kind: z.enum(["service", "package", "addon", "subservice", "plan"]),
  referenceId: z.string().uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(500).nullable(),
  unitPriceCents: z.number().int(),
  quantity: z.number().positive().max(100000),
  unitLabel: z.string().max(30).nullable(),
  parentReferenceId: z.string().uuid().nullable(),
  overrides: z.object({
    name: z.boolean(),
    description: z.boolean(),
    unitPriceCents: z.boolean(),
  }),
});

export const presentationCustomerSnapshotSchema = z.object({
  customerId: z.string().uuid(),
  name: z.string().min(1).max(120),
  email: z.string().email().nullable(),
  phone: z.string().max(20).nullable(),
  addressLine1: z.string().min(1).max(200),
  addressLine2: z.string().max(200).nullable(),
  city: z.string().min(1).max(100),
  state: z.string().min(2).max(40),
  zip: z.string().min(5).max(10),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
});

const optionSnapshotSchema = z
  .object({
    customerName: z.string().min(1).max(80),
    comparisonLabel: z.string().max(40).nullable(),
    recommended: z.boolean(),
    copy: z.string().max(400).nullable(),
    items: z.array(catalogLineSnapshotSchema).min(1).max(40),
    totalCents: z.number().int().nonnegative(),
    media: z.unknown().optional(),
    plan: planCadenceSpecSchema.nullable().optional(),
  })
  .superRefine((option, ctx) => {
    if (snapshotTotalCents(option.items) !== option.totalCents) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Option total does not match item snapshots",
        path: ["totalCents"],
      });
    }
  })
  .transform((option) => ({
    ...option,
    media: sanitizeOptionMedia(option.media),
  }));

export const presentationVersionSnapshotSchema = z.object({
  headline: z.string().min(1).max(120),
  options: z.array(optionSnapshotSchema).min(1).max(3),
  followThrough: z.object({
    createQuote: z.boolean(),
    schedule: z.enum(["none", "optional", "required"]),
    invoiceAfterComplete: z.boolean(),
    // Optional so older published JSON still parses. Always coerced off.
    collectDeposit: z
      .boolean()
      .optional()
      .transform(() => false),
  }),
  planTemplateId: z.string().uuid().nullable(),
  vinnyDraft: z
    .object({
      source: z.enum(["manual", "vinny"]),
      assumptions: z.array(z.string()),
      unresolvedFacts: z.array(z.string()),
    })
    .nullable(),
  customer: presentationCustomerSnapshotSchema.nullable().default(null),
  signUp: z
    .object({
      source: z.enum(["quote", "text"]),
      quoteId: z.string().uuid().nullable(),
      bookingId: z.string().uuid().nullable(),
    })
    .nullable()
    .optional(),
});

export function clampPresentationOptions(
  options: PresentationOptionSnapshot[],
): PresentationOptionSnapshot[] {
  return options.slice(0, 3);
}

export function defaultFollowThrough(): PresentationFollowThrough {
  return {
    createQuote: true,
    schedule: "optional",
    invoiceAfterComplete: true,
    collectDeposit: false,
  };
}

export function buildSyntheticReviewSnapshot(input: {
  headline?: string;
  items: CatalogLineSnapshot[];
  totalCents: number;
  customer?: PresentationCustomerSnapshot | null;
}): PresentationVersionSnapshot {
  return {
    headline: input.headline ?? "Review these options",
    options: [
      {
        customerName: "Selected work",
        comparisonLabel: null,
        recommended: false,
        copy: null,
        items: input.items,
        totalCents: input.totalCents,
        media: EMPTY_OPTION_MEDIA,
      },
    ],
    followThrough: defaultFollowThrough(),
    planTemplateId: null,
    vinnyDraft: null,
    customer: input.customer ?? null,
  };
}

export function parseStoredPresentationSnapshot(
  raw: unknown,
): { ok: true; snapshot: PresentationVersionSnapshot } | { ok: false; error: string } {
  const parsed = presentationVersionSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Stored snapshot is invalid" };
  }
  return { ok: true, snapshot: parsed.data };
}

/** Public GET never returns stored customer contact or address. */
export function publicPresentationSnapshot(snapshot: PresentationVersionSnapshot): {
  headline: string;
  options: PresentationOptionSnapshot[];
  followThrough: PresentationFollowThrough;
  planTemplateId: string | null;
  vinnyDraft: PresentationVersionSnapshot["vinnyDraft"];
} {
  return {
    headline: snapshot.headline,
    options: snapshot.options,
    followThrough: snapshot.followThrough,
    planTemplateId: snapshot.planTemplateId,
    vinnyDraft: snapshot.vinnyDraft,
  };
}
