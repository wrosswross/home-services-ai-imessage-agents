import { prisma } from "@/records/lib/prisma";
import type { Prisma, ProviderTier } from "@/records/db/client";

type TxClient = Prisma.TransactionClient;

const USAGE_FIELDS = {
  id: true,
  tier: true,
  usageCycleStart: true,
  estimatesUsedThisMonth: true,
  invoicesUsedThisMonth: true,
  vinnyUsedThisMonth: true,
} as const;

const RESET_DATA = {
  estimatesUsedThisMonth: 0,
  invoicesUsedThisMonth: 0,
  vinnyUsedThisMonth: 0,
} as const;

export type UsageSnapshot = {
  id: string;
  tier: ProviderTier;
  usageCycleStart: Date;
  estimatesUsedThisMonth: number;
  invoicesUsedThisMonth: number;
  vinnyUsedThisMonth: number;
};

export async function ensureUsageCycleCurrentFor(
  providerProfileId: string,
  tx?: TxClient,
): Promise<UsageSnapshot> {
  const db = tx ?? prisma;

  const provider = await db.providerProfile.findUniqueOrThrow({
    where: { id: providerProfileId },
    select: USAGE_FIELDS,
  });

  if (!isCycleExpired(provider.usageCycleStart)) {
    return provider;
  }

  return db.providerProfile.update({
    where: { id: providerProfileId },
    data: { ...RESET_DATA, usageCycleStart: new Date() },
    select: USAGE_FIELDS,
  });
}

/**
 * Add whole calendar months, clamping to the last valid day of the target month.
 *
 * Native `setMonth` overflows instead of clamping: Jan 31 + 1 month becomes
 * Mar 3, because Feb 31 does not exist and rolls forward. Used directly for a
 * billing anniversary that hands every month-end provider a free extra month of
 * usage. Clamping to Feb 28 matches the standard billing convention: the
 * anniversary of the 31st in a shorter month is that month's last day.
 */
export function addMonthsClamped(date: Date, months: number): Date {
  const day = date.getDate();
  const result = new Date(date);
  // Land on the 1st before shifting so the shift itself can never overflow,
  // then clamp the day back down to what the target month actually has.
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const daysInTargetMonth = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, daysInTargetMonth));
  return result;
}

export function isCycleExpired(cycleStart: Date): boolean {
  return new Date() >= addMonthsClamped(cycleStart, 1);
}

export async function resetExpiredUsageCycles(): Promise<number> {
  // A single SQL-expressible cutoff cannot reproduce per-row clamped
  // anniversaries exactly, so this stays an approximation; rows it misses at the
  // boundary are caught by ensureUsageCycleCurrentFor on the next request.
  const cutoff = addMonthsClamped(new Date(), -1);

  const { count } = await prisma.providerProfile.updateMany({
    where: { usageCycleStart: { lt: cutoff } },
    data: { ...RESET_DATA, usageCycleStart: new Date() },
  });

  return count;
}
