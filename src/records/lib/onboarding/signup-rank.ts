import type { Prisma, PrismaClient } from "@/records/db/client";

type Tx = Prisma.TransactionClient | PrismaClient;

/** Advisory lock key scoped to signup-rank allocation (arbitrary stable int). */
const SIGNUP_RANK_LOCK_KEY = 872_014;

/**
 * Synthetic / internal accounts must not consume vanity ranks.
 * Keep this narrow: real customers use normal emails.
 */
export function isExcludedFromSignupRank(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (normalized.endsWith("@village.test")) return true;
  if (normalized.startsWith("qa-onboarding-") && normalized.endsWith("@village.example.com")) {
    return true;
  }
  if (normalized === "cupertino@village.example.com") return true;
  if (normalized === "dev@village.example.com") return true;
  return false;
}

/**
 * Allocate the next celebratory signup rank (max existing + 1).
 * Uses a transaction-scoped advisory lock so two concurrent onboardings
 * cannot receive the same number.
 */
export async function allocateNextSignupRank(tx: Tx): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SIGNUP_RANK_LOCK_KEY})`;
  const agg = await tx.providerProfile.aggregate({
    _max: { signupRank: true },
  });
  return (agg._max.signupRank ?? 0) + 1;
}

/**
 * Ensure a profile has a signup rank. No-op if already set.
 * Used as a safety net on the done screen for edge cases where the
 * profile-completion path did not assign one.
 */
export async function ensureSignupRank(tx: Tx, providerProfileId: string): Promise<number> {
  const existing = await tx.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { signupRank: true },
  });
  if (existing?.signupRank != null) return existing.signupRank;

  const next = await allocateNextSignupRank(tx);
  const updated = await tx.providerProfile.updateMany({
    where: { id: providerProfileId, signupRank: null },
    data: { signupRank: next },
  });
  if (updated.count === 0) {
    // Lost a race: another writer assigned the rank; re-read.
    const again = await tx.providerProfile.findUnique({
      where: { id: providerProfileId },
      select: { signupRank: true },
    });
    if (again?.signupRank == null) {
      throw new Error(`Failed to assign signupRank for profile ${providerProfileId}`);
    }
    return again.signupRank;
  }
  return next;
}
