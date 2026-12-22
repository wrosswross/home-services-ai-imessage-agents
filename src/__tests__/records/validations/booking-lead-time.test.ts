import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOOKING_LEAD_TIME_MESSAGE,
  createBookingSchema,
  meetsBookingLeadTime,
  MIN_BOOKING_LEAD_HOURS,
  storefrontBookingSchema,
} from "@/records/lib/validations/booking";

/** Noon on the QA date from the bug report. */
const NOON = new Date("2026-08-10T12:00:00.000Z");

const STOREFRONT_BASE = {
  serviceId: "a0000000-0000-4000-8000-000000000001",
  customerName: "Jane Doe",
  customerEmail: "jane@example.com",
  customerPhone: "+15125550100",
  addressLine1: "123 Main St",
  city: "Austin",
  state: "TX",
  zip: "78701",
  latitude: 30.2672,
  longitude: -97.7431,
  addressConfirmed: true,
};

const CREATE_BASE = {
  providerProfileId: "c0000000-0000-4000-8000-000000000001",
  addressLine1: "123 Main St",
  city: "Austin",
  state: "TX",
  zip: "78701",
  latitude: 30.2672,
  longitude: -97.7431,
};

describe("booking lead-time validation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it(`rejects a same-day past time (9:00 AM when now is noon)`, () => {
    const scheduledAt = "2026-08-10T09:00:00.000Z";
    expect(meetsBookingLeadTime(scheduledAt)).toBe(false);

    const storefront = storefrontBookingSchema.safeParse({ ...STOREFRONT_BASE, scheduledAt });
    expect(storefront.success).toBe(false);
    if (!storefront.success) {
      expect(storefront.error.issues[0]?.message).toBe(BOOKING_LEAD_TIME_MESSAGE);
    }

    const create = createBookingSchema.safeParse({ ...CREATE_BASE, scheduledAt });
    expect(create.success).toBe(false);
    if (!create.success) {
      expect(create.error.issues[0]?.message).toBe(BOOKING_LEAD_TIME_MESSAGE);
    }
  });

  it(`rejects a time inside the ${MIN_BOOKING_LEAD_HOURS}h lead window`, () => {
    // Noon + 1h is still inside the 2h lead window.
    const scheduledAt = "2026-08-10T13:00:00.000Z";
    expect(meetsBookingLeadTime(scheduledAt)).toBe(false);

    expect(storefrontBookingSchema.safeParse({ ...STOREFRONT_BASE, scheduledAt }).success).toBe(
      false,
    );
    expect(createBookingSchema.safeParse({ ...CREATE_BASE, scheduledAt }).success).toBe(false);
  });

  it("accepts a time at least 3 hours from now", () => {
    const scheduledAt = "2026-08-10T15:00:00.000Z";
    expect(meetsBookingLeadTime(scheduledAt)).toBe(true);

    expect(storefrontBookingSchema.safeParse({ ...STOREFRONT_BASE, scheduledAt }).success).toBe(
      true,
    );
    expect(createBookingSchema.safeParse({ ...CREATE_BASE, scheduledAt }).success).toBe(true);
  });
});
