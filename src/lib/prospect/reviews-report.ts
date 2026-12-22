// "Your reviews, and how Village grows them." Find the prospect's Google
// listing, compare it to the top pros a homeowner would see for their trade
// and town, and turn the gap into something Village does for them.
// Nothing from Places is stored except the place id (Places terms).

import { randomBytes } from "node:crypto";

import type { ProviderSignupDraft } from "@prisma/client";

import { commsAppBase } from "@/lib/documents/document-delivery";
import { prisma } from "@/lib/prisma";
import { distanceKm } from "@/lib/prospect/route-stops";
import {
  buildWriteReviewUrl,
  getBusinessDetails,
  searchBusinesses,
  type BusinessPlace,
} from "@/lib/prospect/google";

const TOP_PRO_MIN_RATING = 4;
const TOP_PRO_MIN_REVIEWS = 10;
/** Competitors further than this from their listing aren't who homeowners compare them to. */
const COMPETITOR_RADIUS_KM = 25;
// Lead-gen marketplaces show up in trade searches with national review counts.
// They are not the local pro a homeowner is choosing between.
const MARKETPLACE_NAMES = [
  "lawnstarter",
  "angi",
  "homeadvisor",
  "thumbtack",
  "taskrabbit",
  "greenpal",
  "handy",
  "yelp",
  "porch",
  "networx",
];

export function isMarketplace(name: string): boolean {
  const words = name.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/);
  return MARKETPLACE_NAMES.some((m) => words.includes(m));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export type ReviewsReport = {
  mine: BusinessPlace;
  query: string;
  /** 1-based position in the homeowner-style search, or null if not in the top 20. */
  position: number | null;
  top: BusinessPlace[];
  topAvgRating: number | null;
  /** Median review count of the top pros (median, so one giant can't skew it). */
  topAvgReviews: number;
  reviewsToMatch: number;
  missing: string[];
  writeReviewUrl: string;
};

export function buildReviewsQuery(trade: string, area: string): string {
  return `${trade.trim()} near ${area.trim()}`;
}

/** Listings that could be theirs, for them to confirm. */
export async function findBusinessCandidates(
  businessName: string,
  area: string,
): Promise<BusinessPlace[]> {
  return searchBusinesses(`${businessName} ${area}`, 3);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Pure: rank, gap, and profile checklist from fetched listings. */
export function compareListings(
  mine: BusinessPlace,
  results: BusinessPlace[],
  query: string,
): ReviewsReport {
  const index = results.findIndex((p) => p.placeId === mine.placeId);
  // Search order is mostly name/keyword relevance, so a 2.6-star listing can
  // come first. "Top pros" are the most-reviewed 4+ star competitors with a
  // real track record (10+ reviews) instead.
  const others = results.filter(
    (p) =>
      p.placeId !== mine.placeId &&
      !isMarketplace(p.name) &&
      (!mine.location || !p.location || distanceKm(mine.location, p.location) <= COMPETITOR_RADIUS_KM),
  );
  const strong = others
    .filter((p) => (p.rating ?? 0) >= TOP_PRO_MIN_RATING && p.reviewCount >= TOP_PRO_MIN_REVIEWS)
    .sort((a, b) => b.reviewCount - a.reviewCount);
  const top = (strong.length > 0 ? strong : others).slice(0, 3);
  const rated = top.filter((p) => p.rating != null);
  const topAvgRating =
    rated.length > 0 ? round1(rated.reduce((s, p) => s + p.rating!, 0) / rated.length) : null;
  // Median, so one very large competitor can't turn the gap into a number nobody could close.
  const topAvgReviews = median(top.map((p) => p.reviewCount));

  const missing: string[] = [];
  if (!mine.hasHours) missing.push("business hours");
  if (!mine.websiteUri) missing.push("a website link");
  if (mine.photoCount < 10) missing.push(`photos (has ${mine.photoCount}, top pros usually have 10+)`);

  return {
    mine,
    query,
    position: index >= 0 ? index + 1 : null,
    top,
    topAvgRating,
    topAvgReviews,
    reviewsToMatch: Math.max(0, topAvgReviews - mine.reviewCount),
    missing,
    writeReviewUrl: buildWriteReviewUrl(mine.placeId),
  };
}

export async function buildReviewsReport(
  placeId: string,
  query: string,
): Promise<ReviewsReport | null> {
  const mine = await getBusinessDetails(placeId);
  if (!mine) return null;
  const results = await searchBusinesses(
    query,
    20,
    mine.location ? { point: mine.location, radiusMeters: COMPETITOR_RADIUS_KM * 1000 } : undefined,
  );
  return compareListings(mine, results, query);
}

/** Remember their listing and search, and mint the card token. */
export async function saveReviewsLookup(
  draft: ProviderSignupDraft,
  placeId: string,
  query: string,
): Promise<string> {
  const token = draft.reviewsCardToken ?? randomBytes(16).toString("base64url");
  await prisma.providerSignupDraft.update({
    where: { id: draft.id },
    data: { googlePlaceId: placeId, reviewsQuery: query, reviewsCardToken: token },
  });
  return token;
}

export function buildReviewsCardUrl(token: string): string {
  return `${commsAppBase()}/api/cards/prospect/reviews/${token}`;
}

/** Plain-text facts for the agent to turn into its reply. */
export function describeReviewsReport(report: ReviewsReport): string {
  const { mine } = report;
  const lines = [
    `Their listing: ${mine.name}, ${mine.rating ?? "no"} stars from ${mine.reviewCount} reviews.`,
    report.position
      ? `Shows up around #${report.position} when a homeowner searches "${report.query}" (approximate; Google results vary by person and place).`
      : `Not in the top 20 when a homeowner searches "${report.query}".`,
    `Top pros nearby (most-reviewed with 4+ stars and 10+ reviews): ${report.top
      .map((p) => `${p.name} ${p.rating ?? "-"} stars, ${p.reviewCount} reviews`)
      .join("; ")}.`,
    report.reviewsToMatch > 0
      ? `About ${report.reviewsToMatch} more reviews to match a typical top pro nearby (${report.topAvgReviews}).`
      : "They already have as many reviews as the top pros. Say so.",
    report.missing.length > 0
      ? `Missing from their Google profile: ${report.missing.join(", ")}.`
      : "Their Google profile has hours, a website, and photos.",
    `Their Google review link: ${report.writeReviewUrl}`,
  ];
  if (mine.reviews.length > 0) {
    lines.push(
      "Recent review excerpts (summarize what customers praise in your own words; do not quote reviews):",
      ...mine.reviews.slice(0, 5).map((r) => `- ${r.text.slice(0, 280)}`),
    );
  }
  return lines.join("\n");
}
