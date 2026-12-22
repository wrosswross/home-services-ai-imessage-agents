// "About the business" block for homeowner threads linked to one provider.
//
// The homeowner agent speaks for a small business, but it used to know only
// the business name, so it could book and quote yet couldn't talk about the
// work with any pride or specifics. This gives it the owner's first name,
// where they work, what they offer, their own bio, and their reputation.
// Prices stay with get_provider_service_menu so they're always read fresh.
// Fail-soft: a missing block must never block a customer's turn.

import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getProviderSnapshot, getServiceMenu } from "@/lib/provider/provider-data";

const MAX_SERVICES = 10;

export type ProviderAbout = {
  businessName: string;
  ownerFirstName: string | null;
  area: string | null;
  services: string[];
  bio: string | null;
  ratingAvg: number | null;
  ratingCount: number;
  showRatings: boolean;
  jobsCompleted: number;
};

/** Renders the block. Pure, so the prompt shape is testable without a DB. */
export function formatProviderAboutBlock(about: ProviderAbout): string {
  const lines = [`## About ${about.businessName}`, ""];
  lines.push(
    "This is the business you work for. Use it to talk about their work with confidence and specifics, the way their best office person would.",
  );
  if (about.ownerFirstName) {
    lines.push(
      `- Owner: ${about.ownerFirstName}. You can say "${about.ownerFirstName} will take a look" or similar, but you are never ${about.ownerFirstName}.`,
    );
  }
  if (about.area) lines.push(`- Works in: ${about.area}`);
  if (about.services.length > 0) lines.push(`- Services: ${about.services.join(", ")}`);
  if (about.bio) lines.push(`- In their own words: "${about.bio}"`);
  if (about.showRatings && about.ratingAvg !== null && about.ratingCount > 0) {
    lines.push(`- Reviews: ${about.ratingAvg.toFixed(1)} stars from ${about.ratingCount} reviews`);
  }
  if (about.jobsCompleted > 0) lines.push(`- Jobs completed through Village: ${about.jobsCompleted}`);
  lines.push(
    "Prices aren't listed here on purpose: read them from get_provider_service_menu so they're current.",
  );
  return lines.join("\n");
}

/** Loads and renders the block for a linked provider, or null. */
export async function buildProviderAboutBlock(
  providerProfileId: string,
): Promise<string | null> {
  try {
    const [snapshot, menu, extra] = await Promise.all([
      getProviderSnapshot(providerProfileId),
      getServiceMenu(providerProfileId),
      prisma.$queryRaw<Array<{ bio: string | null; show_ratings: boolean | null }>>(Prisma.sql`
        SELECT bio, show_ratings FROM public.provider_profiles
        WHERE id = ${providerProfileId}::uuid LIMIT 1
      `),
    ]);
    if (!snapshot?.businessName) return null;

    const active = menu.filter((m) => m.isActive);
    const services = [
      ...new Set(
        (active.length > 0 ? active : menu).map((m) =>
          m.kind === "offering" ? m.categoryName : m.name,
        ),
      ),
    ].slice(0, MAX_SERVICES);

    const area = [snapshot.city, snapshot.state].filter(Boolean).join(", ") || null;

    return formatProviderAboutBlock({
      businessName: snapshot.businessName,
      ownerFirstName: snapshot.ownerFirstName?.trim() || null,
      area,
      services,
      bio: extra[0]?.bio?.trim() || null,
      ratingAvg: snapshot.ratingAvg,
      ratingCount: snapshot.ratingCount,
      showRatings: extra[0]?.show_ratings ?? true,
      jobsCompleted: snapshot.jobsCompleted,
    });
  } catch (err) {
    logger.warn("provider_about_failed", {
      providerProfileId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
