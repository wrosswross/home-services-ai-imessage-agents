import "server-only";

import { randomUUID } from "node:crypto";

import type { Prisma } from "@/records/db/client";

import {
  captureEmbedSnippet,
  captureHostedPath,
  captureHostedShareUrl,
  defaultCaptureSnapshot,
  parseCaptureSnapshot,
  setCaptureFieldMode,
  type CaptureFormSnapshot,
} from "@/records/lib/forms/capture-snapshot";
import {
  CAPTURE_PROVIDER_NAME_SELECT,
  captureHeadlineProviderName,
} from "@/records/lib/forms/capture-form-record";
import type { TradeLandingSlug } from "@/records/lib/marketing/trade-landing";
import { resolveAccentContrast } from "@/records/lib/forms/capture-theme";
import { prisma } from "@/records/lib/prisma";
import { trackServerEvent } from "@/records/lib/posthog/track";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";

import { defaultQuoteQuizConfig, parseQuoteQuizConfig, type QuoteQuizConfig } from "./config";
import { parseCustomQuizConfig, unpricedPricingField, type UnpricedPricing } from "./custom";
import { quoteItemsFromServices } from "./from-services";
import { hasServiceArea, providerServiceAreaFrom, quizServiceAreaLabel } from "./service-area";

/** The app client or a transaction, so callers can hold a lock around a save. */
type Db = Prisma.TransactionClient;

export type QuoteQuizAccess = { allowed: boolean; via: "ad_signup" | "plan" | "owned" | null };

/**
 * Who gets a quote quiz. Free for anyone who signed up from an ad: the quiz
 * ad on the web (the promise on /for/[trade]) or an ad keyword they texted
 * ("WASH"), which is the same ad with a text button. Otherwise it comes with
 * lead forms on Lite, Pro, and complimentary beta accounts.
 */
export async function quoteQuizAccess(userId: string): Promise<QuoteQuizAccess> {
  const [profile, attribution] = await Promise.all([
    prisma.providerProfile.findUnique({
      where: { userId },
      select: { id: true, tier: true, planSource: true },
    }),
    prisma.signupAttribution
      .findUnique({ where: { userId }, select: { magnet: true, channel: true, adKeyword: true } })
      .catch(() => null),
  ]);
  if (!profile) return { allowed: false, via: null };
  if (attribution?.magnet === "quote-quiz") return { allowed: true, via: "ad_signup" };
  if (attribution?.channel === "text" && attribution.adKeyword) {
    return { allowed: true, via: "ad_signup" };
  }
  if (hasProviderPlanFeature(profile, "forms.lead-forms")) return { allowed: true, via: "plan" };
  // A quiz they already have (claimed free from the homepage) stays editable.
  if (await findQuoteQuizForm(profile.id)) return { allowed: true, via: "owned" };
  return { allowed: false, via: null };
}

/** The provider's quiz form, if any. A provider has at most one live quiz. */
export async function findQuoteQuizForm(providerProfileId: string, db: Db = prisma) {
  const forms = await db.captureForm.findMany({
    where: { providerProfileId, status: { not: "archived" } },
    select: { id: true, status: true, testMode: true, draftSnapshot: true, updatedAt: true },
    orderBy: { createdAt: "asc" },
  });
  for (const form of forms) {
    const quiz = parseQuoteQuizConfig((form.draftSnapshot as { quiz?: unknown } | null)?.quiz);
    if (quiz) return { ...form, quiz };
  }
  return null;
}

function quizSnapshot(businessName: string, config: QuoteQuizConfig): CaptureFormSnapshot {
  let snapshot = defaultCaptureSnapshot(`Get a price from ${businessName}`);
  // The quiz asks its own questions; the contact step is name, mobile, consent.
  for (const key of ["email", "message", "service", "address"] as const) {
    snapshot = setCaptureFieldMode(snapshot, key, "off");
  }
  return { ...snapshot, quiz: config };
}

/**
 * Create or update the provider's quiz and publish it, so the hosted link and
 * any embed show the new prices right away. Keeps the provider's headline,
 * intro, and theme when the form already exists. `customize` edits the
 * snapshot before the one publish (the homepage instant form sets its
 * headline and color that way, instead of publishing three versions).
 */
export async function saveQuoteQuiz(input: {
  providerProfileId: string;
  config: QuoteQuizConfig;
  customize?: (snapshot: CaptureFormSnapshot) => CaptureFormSnapshot;
  db?: Db;
}) {
  const db = input.db ?? prisma;
  const profile = await db.providerProfile.findUniqueOrThrow({
    where: { id: input.providerProfileId },
    select: CAPTURE_PROVIDER_NAME_SELECT,
  });
  const businessName = captureHeadlineProviderName(profile);
  const existing = await findQuoteQuizForm(input.providerProfileId, db);
  const base: CaptureFormSnapshot = existing
    ? { ...parseCaptureSnapshot(existing.draftSnapshot), quiz: input.config }
    : quizSnapshot(businessName, input.config);
  const snapshot = input.customize ? { ...input.customize(base), quiz: input.config } : base;
  const versionId = randomUUID();
  const data = {
    status: "published" as const,
    draftSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    currentPublishedVersionId: versionId,
    versions: {
      create: {
        id: versionId,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        publishedAt: new Date(),
      },
    },
  };
  const form = existing
    ? await db.captureForm.update({ where: { id: existing.id }, data, select: { id: true } })
    : await db.captureForm.create({
        data: { providerProfileId: input.providerProfileId, name: "Instant quote", ...data },
        select: { id: true },
      });
  return { formId: form.id, created: !existing };
}

/**
 * Puts the color read from the owner's website (homepage instant quote) on
 * their quiz and republishes it, so the live form matches the preview they
 * saw. Colors that can't carry readable button text are ignored.
 */
export async function applyQuoteQuizAccent(input: {
  providerProfileId: string;
  accent: string;
}): Promise<{ applied: boolean }> {
  const contrast = resolveAccentContrast(input.accent);
  if (!contrast.ok) return { applied: false };
  const existing = await findQuoteQuizForm(input.providerProfileId);
  if (!existing) return { applied: false };
  const current = parseCaptureSnapshot(existing.draftSnapshot);
  const snapshot: CaptureFormSnapshot = {
    ...current,
    theme: { ...current.theme, accent: contrast.accent },
  };
  const versionId = randomUUID();
  await prisma.captureForm.update({
    where: { id: existing.id },
    data: {
      draftSnapshot: snapshot as unknown as Prisma.InputJsonValue,
      ...(existing.status === "published"
        ? {
            currentPublishedVersionId: versionId,
            versions: {
              create: {
                id: versionId,
                snapshot: snapshot as unknown as Prisma.InputJsonValue,
                publishedAt: new Date(),
              },
            },
          }
        : {}),
    },
  });
  return { applied: true };
}

/**
 * Onboarding: a provider who picked an ad trade and is entitled gets a live
 * quiz at default prices, so "your quiz is ready" is true on day one. Never
 * replaces an existing quiz. Fail-soft.
 */
export async function ensureQuoteQuizForTrade(input: {
  userId: string;
  providerProfileId: string;
  trade: TradeLandingSlug;
}): Promise<void> {
  try {
    const access = await quoteQuizAccess(input.userId);
    if (!access.allowed) return;
    if (await findQuoteQuizForm(input.providerProfileId)) return;
    const { formId } = await saveQuoteQuiz({
      providerProfileId: input.providerProfileId,
      config: defaultQuoteQuizConfig(input.trade),
    });
    await trackServerEvent({
      distinctId: input.userId,
      event: "quote_quiz_created",
      providerProfileId: input.providerProfileId,
      properties: { trade: input.trade, source: "onboarding", via: access.via, form_id: formId },
    });
  } catch (err) {
    console.error("[quote-quiz] could not create the onboarding quiz", err);
  }
}

/**
 * Admin owner setup: a done-for-you page gets a live quote form built from the
 * services and prices just put on it. Done-for-you owners are on Free with no
 * ad attribution, so `ensureQuoteQuizForTrade` skips them; once this form
 * exists, `quoteQuizAccess` treats it as owned and the owner can edit it.
 * Never replaces an existing form. Fail-soft: setup never fails over it.
 */
export async function ensureOwnListQuoteQuiz(input: {
  userId: string;
  providerProfileId: string;
  /** How unpriced services get priced. Omitted means by text. */
  unpricedPricing?: UnpricedPricing;
}): Promise<{ formId: string } | null> {
  try {
    if (await findQuoteQuizForm(input.providerProfileId)) return null;
    const services = await prisma.providerService.findMany({
      where: { providerProfileId: input.providerProfileId, isActive: true, deletedAt: null },
      select: { name: true, pricingType: true, basePriceCents: true, unitLabel: true },
      orderBy: { sortOrder: "asc" },
    });
    const config = parseCustomQuizConfig({
      kind: "custom",
      items: quoteItemsFromServices(services),
      checkServiceArea: false,
      ...unpricedPricingField(input.unpricedPricing),
    });
    if (!config) return null;
    const { formId } = await saveQuoteQuiz({ providerProfileId: input.providerProfileId, config });
    await trackServerEvent({
      distinctId: input.userId,
      event: "quote_quiz_created",
      providerProfileId: input.providerProfileId,
      properties: {
        trade: "custom",
        items: config.items.length,
        source: "admin_setup",
        via: "admin_setup",
        form_id: formId,
      },
    });
    return { formId };
  } catch (err) {
    console.error("[quote-quiz] could not create the owner setup quote form", err);
    return null;
  }
}

/**
 * The provider's live quote quiz, for the booking page, which runs it inline.
 * Only a published, non-test form whose live version is a quiz counts, so the
 * page never shows a draft. Fail-soft: the page renders without it.
 */
export async function findPublishedQuoteQuiz(providerProfileId: string): Promise<{
  formId: string;
  path: string;
  quiz: QuoteQuizConfig;
  /** Set when the owner turned the area check on and has an area: the quiz opens with "Where's the job?". */
  serviceArea: { label: string | null } | null;
} | null> {
  try {
    const forms = await prisma.captureForm.findMany({
      where: {
        providerProfileId,
        status: "published",
        testMode: false,
        currentPublishedVersionId: { not: null },
      },
      select: { id: true, currentPublishedVersionId: true },
      orderBy: { createdAt: "asc" },
    });
    if (forms.length === 0) return null;
    const versions = await prisma.captureFormVersion.findMany({
      where: { id: { in: forms.map((f) => f.currentPublishedVersionId as string) } },
      select: { id: true, snapshot: true },
    });
    const quizByVersion = new Map<string, QuoteQuizConfig>();
    for (const v of versions) {
      const quiz = parseQuoteQuizConfig((v.snapshot as { quiz?: unknown } | null)?.quiz);
      if (quiz) quizByVersion.set(v.id, quiz);
    }
    for (const form of forms) {
      const quiz = quizByVersion.get(form.currentPublishedVersionId as string);
      if (quiz) {
        return {
          formId: form.id,
          path: captureHostedPath(form.id),
          quiz,
          serviceArea: quiz.checkServiceArea ? await findQuizServiceArea(providerProfileId) : null,
        };
      }
    }
    return null;
  } catch (err) {
    console.error("[quote-quiz] could not look up the published quiz", err);
    return null;
  }
}

/** The public area label for the quiz's area step, or null when no area is set. Fail-soft. */
async function findQuizServiceArea(
  providerProfileId: string,
): Promise<{ label: string | null } | null> {
  try {
    const profile = await prisma.providerProfile.findUnique({
      where: { id: providerProfileId },
      select: {
        neighborhood: true,
        serviceAreaZips: true,
        serviceRadiusMiles: true,
        latitude: true,
        longitude: true,
        serviceLocations: {
          orderBy: { sortOrder: "asc" },
          select: { label: true, zip: true, placeId: true, latitude: true, longitude: true },
        },
      },
    });
    if (!profile || !hasServiceArea(providerServiceAreaFrom(profile))) return null;
    return { label: quizServiceAreaLabel(profile) };
  } catch (err) {
    console.error("[quote-quiz] could not load the service area", err);
    return null;
  }
}

/** Whether the owner has a service area the quiz could check (settings hint). */
export async function providerHasServiceArea(providerProfileId: string): Promise<boolean> {
  return (await findQuizServiceArea(providerProfileId)) !== null;
}

/** Hosted path of the provider's live quiz, or null. */
export async function findPublishedQuoteQuizPath(
  providerProfileId: string,
): Promise<string | null> {
  return (await findPublishedQuoteQuiz(providerProfileId))?.path ?? null;
}

export function quoteQuizLinks(origin: string, formId: string) {
  return {
    url: captureHostedShareUrl(origin, formId),
    embedSnippet: captureEmbedSnippet(origin, formId),
  };
}
