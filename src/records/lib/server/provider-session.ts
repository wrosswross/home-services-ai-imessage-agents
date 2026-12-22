import "server-only";

import { cache } from "react";
import type { ProviderTier } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";

const FALLBACK_TIER: ProviderTier = "FREE";

type PrismaLikeError = {
  code?: string;
  meta?: {
    column?: string;
  };
};

export function isMissingProviderTierColumnError(
  error: Error | PrismaLikeError | null | undefined,
): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const prismaError = error as PrismaLikeError;
  return (
    prismaError.code === "P2022" &&
    typeof prismaError.meta?.column === "string" &&
    prismaError.meta.column.includes("provider_profiles.tier")
  );
}

/**
 * Request-scoped user row for dashboard bootstrap + plan access.
 * Dedupes the duplicate `prisma.user.findUnique` calls that used to run
 * inside `getAreaPageContext` and `getProviderPlanAccess` on the same RSC pass.
 */
export const getProviderUserRow = cache(async (userId: string) => {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      firstName: true,
      lastName: true,
      email: true,
      isStudent: true,
      studentStatusVerified: true,
    },
  });
});

/**
 * Request-scoped provider profile core fields (identity + tier).
 * Preserves the P2022 missing-`tier` column fallback used during migrations.
 */
export const getProviderProfileCore = cache(async (userId: string) => {
  try {
    return await prisma.providerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        businessName: true,
        profilePhotoUrl: true,
        slug: true,
        tier: true,
        planSource: true,
      },
    });
  } catch (error) {
    if (isMissingProviderTierColumnError(error as Error)) {
      const profile = await prisma.providerProfile.findUnique({
        where: { userId },
        select: { id: true, businessName: true, profilePhotoUrl: true, slug: true },
      });
      if (!profile) return null;
      return { ...profile, tier: FALLBACK_TIER, planSource: null };
    }
    throw error;
  }
});
