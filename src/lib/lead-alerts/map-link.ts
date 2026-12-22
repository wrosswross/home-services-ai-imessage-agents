// Short Google Maps links for owner texts: `{origin}/m/{code}` redirects to a
// Google Maps search for the stored address. A full maps.google.com URL with
// an encoded address runs 100+ characters and wraps badly in a text, so the
// alert carries this short link instead.
//
// The row stores the address, never a URL: the redirect target is always
// rebuilt here, so a link can only ever open Google Maps (no open redirect).

import { randomBytes } from "node:crypto";

import { Prisma } from "@prisma/client";

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const CODE_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
// 10 characters from a 56-symbol alphabet is ~58 bits: a home address sits
// behind it, so it must not be guessable by walking short codes.
const CODE_LENGTH = 10;
export const MAP_QUERY_MAX = 300;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** Random unambiguous code (no 0/O, 1/l/I). */
export function generateMapLinkCode(): string {
  // Rejection sampling keeps every symbol equally likely.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let out = "";
  while (out.length < CODE_LENGTH) {
    for (const byte of randomBytes(CODE_LENGTH * 2)) {
      if (byte >= limit) continue;
      out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
      if (out.length === CODE_LENGTH) break;
    }
  }
  return out;
}

export function isMapLinkCode(value: string): boolean {
  return CODE_PATTERN.test(value);
}

/** Collapse whitespace and cap length so equal addresses share one row. */
export function normalizeMapQuery(address: string): string | null {
  const cleaned = address.replace(/\s+/g, " ").trim().slice(0, MAP_QUERY_MAX).trim();
  if (cleaned.length < 3 || /https?:\/\//i.test(cleaned)) return null;
  return cleaned;
}

/** Google's documented cross-platform Maps URL (opens the app on phones). */
export function googleMapsSearchUrl(query: string): string {
  const url = new URL("https://www.google.com/maps/search/");
  url.searchParams.set("api", "1");
  url.searchParams.set("query", query);
  return url.toString();
}

export function mapLinkUrl(code: string, origin: string = env.SHORT_LINK_BASE_URL ?? env.APP_URL): string {
  return `${origin.replace(/\/+$/, "")}/m/${code}`;
}

/**
 * Short link for an address, reusing the tenant's existing link for the same
 * address. Returns null on any failure: the alert goes out without a map line
 * rather than with a long URL or not at all.
 */
export async function getOrCreateMapLink(
  tenantId: string,
  address: string,
): Promise<string | null> {
  const query = normalizeMapQuery(address);
  if (!query) return null;

  try {
    const existing = await prisma.mapLink.findUnique({
      where: { tenantId_query: { tenantId, query } },
      select: { code: true },
    });
    if (existing) return mapLinkUrl(existing.code);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const created = await prisma.mapLink.create({
          data: { tenantId, query, code: generateMapLinkCode() },
          select: { code: true },
        });
        return mapLinkUrl(created.code);
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") {
          throw err;
        }
        // Either a concurrent alert created this address first, or (very
        // rarely) the random code collided. Re-read, then try a new code.
        const raced = await prisma.mapLink.findUnique({
          where: { tenantId_query: { tenantId, query } },
          select: { code: true },
        });
        if (raced) return mapLinkUrl(raced.code);
      }
    }
    return null;
  } catch (err) {
    logger.warn("lead_alert.map_link_failed", { tenantId, err: String(err) });
    return null;
  }
}

/** Resolve a code to its Google Maps URL, or null when unknown. */
export async function resolveMapLink(code: string): Promise<string | null> {
  if (!isMapLinkCode(code)) return null;
  // Public lookup by an unguessable code; the code is the capability, so
  // there is no tenant to filter by here.
  const row = await prisma.mapLink.findUnique({
    where: { code },
    select: { query: true },
  });
  return row ? googleMapsSearchUrl(row.query) : null;
}
