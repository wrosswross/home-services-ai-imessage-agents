import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  customerFindFirst,
  customerCreate,
  customerUpdate,
  recurrenceRuleCreate,
  serviceAgreementCreate,
  bookingCreate,
  bookingUpdate,
  jobDayCreate,
  jobDayFindFirst,
  providerProfileFindUnique,
} = vi.hoisted(() => ({
  customerFindFirst: vi.fn(),
  customerCreate: vi.fn(),
  customerUpdate: vi.fn(),
  recurrenceRuleCreate: vi.fn(),
  serviceAgreementCreate: vi.fn(),
  bookingCreate: vi.fn(),
  bookingUpdate: vi.fn(),
  jobDayCreate: vi.fn(),
  jobDayFindFirst: vi.fn(),
  providerProfileFindUnique: vi.fn(),
}));

vi.mock("@/records/lib/auth/phone", () => ({
  tryNormalizePhoneStrict: (phone: string) =>
    phone.startsWith("+") ? phone : `+1${phone.replace(/\D/g, "")}`,
}));

import { createServiceAgreement } from "@/records/lib/service-agreements/create";
import type { Prisma } from "@/records/db/client";

const PROVIDER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OFFERING_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SERVICE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CUSTOMER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RULE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const AGREEMENT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const BOOKING_ID = "99999999-9999-4999-8999-999999999999";
const JOB_DAY_ID = "88888888-8888-4888-8888-888888888888";

function makeTx(): Prisma.TransactionClient {
  return {
    customer: {
      findFirst: customerFindFirst,
      create: customerCreate,
      update: customerUpdate,
    },
    recurrenceRule: { create: recurrenceRuleCreate },
    serviceAgreement: { create: serviceAgreementCreate },
    booking: { create: bookingCreate, update: bookingUpdate },
    // createInitialJobDay → createJobDaysForBooking → syncBookingScheduledAt
    jobDay: { create: jobDayCreate, findFirst: jobDayFindFirst },
    providerProfile: { findUnique: providerProfileFindUnique },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  customerFindFirst.mockResolvedValue(null);
  customerCreate.mockResolvedValue({
    id: CUSTOMER_ID,
    name: "Jane Doe",
    phone: "+14045550123",
    email: null,
  });
  recurrenceRuleCreate.mockResolvedValue({ id: RULE_ID });
  serviceAgreementCreate.mockResolvedValue({ id: AGREEMENT_ID });
  bookingCreate.mockResolvedValue({ id: BOOKING_ID });
  bookingUpdate.mockResolvedValue({ id: BOOKING_ID });
  jobDayCreate.mockResolvedValue({ id: JOB_DAY_ID });
  jobDayFindFirst.mockResolvedValue({
    startsAt: new Date("2026-08-01T15:00:00.000Z"),
    estimatedDurationMin: 60,
  });
});

describe("createServiceAgreement", () => {
  it("creates customer, rule, agreement, and first booking with first-visit price", async () => {
    const result = await createServiceAgreement(makeTx(), {
      providerProfileId: PROVIDER_ID,
      serviceOfferingId: OFFERING_ID,
      providerServiceId: SERVICE_ID,
      customerName: "Jane Doe",
      customerPhone: "4045550123",
      recurringPriceCents: 5000,
      firstVisitPriceCents: 3000,
      scheduledAt: "2026-08-01T15:00:00.000Z",
      durationMin: 60,
      recurrence: {
        frequency: "biweekly",
        interval: 1,
        startDate: "2026-08-01",
        dayOfWeek: 5,
      },
      address: {
        line1: "123 Main St",
        city: "Atlanta",
        state: "GA",
        zip: "30301",
      },
    });

    expect(result).toEqual({
      agreementId: AGREEMENT_ID,
      bookingId: BOOKING_ID,
      recurrenceRuleId: RULE_ID,
      customerId: CUSTOMER_ID,
    });

    expect(recurrenceRuleCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          frequency: "weekly",
          interval: 2,
          customerPhone: "+14045550123",
        }),
      }),
    );

    expect(serviceAgreementCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "active",
          invoicePolicy: "on_complete",
          recurringPriceCents: 5000,
          firstVisitPriceCents: 3000,
          recurrenceRuleId: RULE_ID,
          customerId: CUSTOMER_ID,
        }),
      }),
    );

    expect(bookingCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "accepted",
          serviceAgreementId: AGREEMENT_ID,
          recurrenceRuleId: RULE_ID,
          quotedAmountCents: 3000,
          totalChargedCents: 3000,
        }),
      }),
    );

    expect(jobDayCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          bookingId: BOOKING_ID,
          providerProfileId: PROVIDER_ID,
          sortOrder: 0,
          clockMode: "inherit",
        }),
      }),
    );
    expect(jobDayCreate).toHaveBeenCalledTimes(1);
  });

  it("stamps a requested clockMode on only the initial JobDay", async () => {
    await createServiceAgreement(makeTx(), {
      providerProfileId: PROVIDER_ID,
      serviceOfferingId: OFFERING_ID,
      providerServiceId: SERVICE_ID,
      customerName: "Jane Doe",
      customerPhone: "4045550123",
      recurringPriceCents: 5000,
      scheduledAt: "2026-08-01T15:00:00.000Z",
      durationMin: 60,
      clockMode: "on",
      recurrence: {
        frequency: "weekly",
        interval: 1,
        startDate: "2026-08-01",
        dayOfWeek: 5,
      },
    });

    expect(jobDayCreate).toHaveBeenCalledTimes(1);
    expect(jobDayCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          bookingId: BOOKING_ID,
          clockMode: "on",
        }),
      }),
    );
  });

  it("reuses an existing CRM customer matched by phone", async () => {
    customerFindFirst.mockResolvedValue({
      id: CUSTOMER_ID,
      name: "Old Name",
      phone: "+14045550123",
      email: "old@example.com",
      addressLine1: "Known St",
      city: null,
      state: null,
      zip: null,
    });
    customerUpdate.mockResolvedValue({
      id: CUSTOMER_ID,
      name: "Jane Doe",
      phone: "+14045550123",
      email: "old@example.com",
    });

    await createServiceAgreement(makeTx(), {
      providerProfileId: PROVIDER_ID,
      serviceOfferingId: OFFERING_ID,
      customerName: "Jane Doe",
      customerPhone: "+14045550123",
      recurringPriceCents: 4000,
      scheduledAt: "2026-08-01T15:00:00.000Z",
      recurrence: {
        frequency: "weekly",
        interval: 1,
        startDate: "2026-08-01",
      },
    });

    expect(customerCreate).not.toHaveBeenCalled();
    expect(customerUpdate).toHaveBeenCalled();
  });

  describe("season good-through marker", () => {
    const base = {
      providerProfileId: PROVIDER_ID,
      serviceOfferingId: OFFERING_ID,
      customerName: "Jane Doe",
      customerPhone: "+14045550123",
      recurringPriceCents: 4000,
      recurrence: { frequency: "weekly" as const, interval: 1, startDate: "2026-08-01" },
    };

    it("a seasonal plan is good through its first visit's season", async () => {
      providerProfileFindUnique.mockResolvedValue({ timezone: "America/New_York" });
      await createServiceAgreement(makeTx(), {
        ...base,
        scheduledAt: "2026-08-01T15:00:00.000Z",
        seasonStartMonth: 3,
        seasonEndMonth: 11,
      });
      expect(serviceAgreementCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ renewedThroughSeason: 2026 }),
        }),
      );
    });

    it("a wrapping plan starting in January belongs to the season that began in November", async () => {
      providerProfileFindUnique.mockResolvedValue({ timezone: "America/New_York" });
      await createServiceAgreement(makeTx(), {
        ...base,
        scheduledAt: "2027-01-11T15:00:00.000Z",
        seasonStartMonth: 11,
        seasonEndMonth: 3,
      });
      expect(serviceAgreementCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ renewedThroughSeason: 2026 }),
        }),
      );
    });

    it("a year-round plan has no marker and skips the timezone lookup", async () => {
      await createServiceAgreement(makeTx(), {
        ...base,
        scheduledAt: "2026-08-01T15:00:00.000Z",
      });
      expect(providerProfileFindUnique).not.toHaveBeenCalled();
      expect(serviceAgreementCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ renewedThroughSeason: null }),
        }),
      );
    });
  });
});
