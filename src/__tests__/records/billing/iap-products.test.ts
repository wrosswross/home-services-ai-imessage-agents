import { describe, expect, it } from "vitest";
import {
  extraSeatsFromStoreId,
  packTasksFromStoreId,
  planFromStoreId,
  storeIdForExtraSeats,
  storeIdForPlan,
  storeIdForVinnyPack,
  tasksForVinnyPack,
} from "@/records/lib/billing/iap-products";

describe("iap-products", () => {
  it("maps Lite and Pro to App Store product ids", () => {
    expect(storeIdForPlan("GROWTH")).toBe("village.lite.monthly");
    expect(storeIdForPlan("SCALE")).toBe("village.pro.monthly");
  });

  it("picks the smallest Apple seat level that covers the extra count", () => {
    expect(storeIdForExtraSeats(1)).toBe("village.seat.1.monthly");
    expect(storeIdForExtraSeats(4)).toBe("village.seat.5.monthly");
    expect(storeIdForExtraSeats(10)).toBe("village.seat.10.monthly");
  });

  it("rejects a non-positive extra-seat count", () => {
    expect(() => storeIdForExtraSeats(0)).toThrow(/positive integer/);
  });

  it("maps Vinny packs to store ids and prepaid task counts", () => {
    expect(storeIdForVinnyPack(500)).toBe("village.vinny.pack5");
    expect(tasksForVinnyPack(500)).toBe(10);
    expect(storeIdForVinnyPack(5000)).toBe("village.vinny.pack50");
    expect(tasksForVinnyPack(5000)).toBe(100);
  });

  it("parses store ids back to plan, seats, and pack tasks", () => {
    expect(planFromStoreId("village.pro.monthly")).toBe("SCALE");
    expect(planFromStoreId("village.vinny.pack5")).toBeNull();
    expect(extraSeatsFromStoreId("village.seat.3.monthly")).toBe(3);
    expect(packTasksFromStoreId("village.vinny.pack25")).toBe(50);
  });
});
