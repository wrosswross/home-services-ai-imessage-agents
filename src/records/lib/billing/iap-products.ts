/**
 * App Store / RevenueCat store identifiers for the August 2025 catalog.
 * Stripe prices live in env (`STRIPE_PRICE_ID_*`). These ids must match
 * App Store Connect when Slice D connects a real app_store app.
 */

export const IAP_PLAN_PRODUCT = {
  GROWTH: "village.lite.monthly",
  SCALE: "village.pro.monthly",
} as const;

export type PaidPlanTarget = keyof typeof IAP_PLAN_PRODUCT;

export const IAP_SEAT_LEVELS = [1, 2, 3, 5, 10] as const;
export type IapSeatLevel = (typeof IAP_SEAT_LEVELS)[number];

export const IAP_VINNY_PACKS = [
  { cents: 500, storeId: "village.vinny.pack5", tasks: 10 },
  { cents: 1500, storeId: "village.vinny.pack15", tasks: 30 },
  { cents: 2500, storeId: "village.vinny.pack25", tasks: 50 },
  { cents: 5000, storeId: "village.vinny.pack50", tasks: 100 },
] as const;

export type VinnyPackCents = (typeof IAP_VINNY_PACKS)[number]["cents"];

export const IAP_ENTITLEMENTS = {
  lite: "village_lite",
  pro: "village_pro",
} as const;

export function storeIdForPlan(target: PaidPlanTarget): string {
  return IAP_PLAN_PRODUCT[target];
}

/** Apple cannot sell the same sub N times. Pick the smallest level that covers `extraSeats`. */
export function storeIdForExtraSeats(extraSeats: number): string {
  if (!Number.isInteger(extraSeats) || extraSeats < 1) {
    throw new Error("extraSeats must be a positive integer");
  }
  const level = IAP_SEAT_LEVELS.find((n) => n >= extraSeats) ?? IAP_SEAT_LEVELS[IAP_SEAT_LEVELS.length - 1];
  return `village.seat.${level}.monthly`;
}

export function storeIdForVinnyPack(cents: VinnyPackCents): string {
  const pack = IAP_VINNY_PACKS.find((p) => p.cents === cents);
  if (!pack) {
    throw new Error(`Unknown Vinny pack ${cents}`);
  }
  return pack.storeId;
}

export function tasksForVinnyPack(cents: VinnyPackCents): number {
  const pack = IAP_VINNY_PACKS.find((p) => p.cents === cents);
  if (!pack) {
    throw new Error(`Unknown Vinny pack ${cents}`);
  }
  return pack.tasks;
}

export function planFromStoreId(storeId: string): PaidPlanTarget | null {
  if (storeId === IAP_PLAN_PRODUCT.GROWTH) return "GROWTH";
  if (storeId === IAP_PLAN_PRODUCT.SCALE) return "SCALE";
  return null;
}

export function extraSeatsFromStoreId(storeId: string): IapSeatLevel | null {
  const match = /^village\.seat\.(\d+)\.monthly$/.exec(storeId);
  if (!match) return null;
  const level = Number(match[1]);
  return (IAP_SEAT_LEVELS as readonly number[]).includes(level) ? (level as IapSeatLevel) : null;
}

export function packTasksFromStoreId(storeId: string): number | null {
  const pack = IAP_VINNY_PACKS.find((p) => p.storeId === storeId);
  return pack ? pack.tasks : null;
}
