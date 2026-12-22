import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const serviceFindMany = vi.fn();
const tx = {
  providerService: { create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  booking: { count: vi.fn() },
  quoteLineItem: { count: vi.fn() },
};

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    providerService: { findMany: (...a: unknown[]) => serviceFindMany(...a) },
    $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  },
}));

import { applyBookingPageChange, planBookingPageChange } from "@/records/lib/booking-page/changes";

const PROFILE = "11111111-1111-4111-8111-111111111111";
const WASH = "22222222-2222-4222-8222-222222222222";
const GUTTER = "33333333-3333-4333-8333-333333333333";

const services = (changes: unknown) => ({ kind: "services" as const, input: changes });

beforeEach(() => {
  vi.clearAllMocks();
  profileFindUnique.mockResolvedValue({
    tier: "FREE",
    planSource: null,
    user: { isStudent: false, studentStatusVerified: false },
  });
  serviceFindMany.mockResolvedValue([
    {
      id: WASH,
      name: "House wash",
      pricingType: "flat",
      basePriceCents: 25000,
      unitLabel: null,
      description: null,
      sortOrder: 0,
    },
    {
      id: GUTTER,
      name: "Gutter cleaning",
      pricingType: "flat",
      basePriceCents: 9000,
      unitLabel: null,
      description: null,
      sortOrder: 1,
    },
  ]);
  tx.booking.count.mockResolvedValue(0);
  tx.quoteLineItem.count.mockResolvedValue(0);
});

describe("service changes", () => {
  it("previews add, rename, reprice and remove without writing", async () => {
    const plan = await planBookingPageChange(
      PROFILE,
      services([
        { action: "add", name: "Driveway wash", priceCents: 15000 },
        { action: "update", service: "house wash", name: "Full house wash", priceCents: 27500 },
        { action: "remove", service: GUTTER },
      ]),
    );
    expect(plan).toEqual({
      ok: true,
      noChange: false,
      lines: [
        "Add Driveway wash, $150 flat",
        "Rename House wash to Full house wash",
        "Full house wash: $250 flat to $275 flat",
        "Remove Gutter cleaning",
      ],
    });
    expect(tx.providerService.create).not.toHaveBeenCalled();
    expect(tx.providerService.updateMany).not.toHaveBeenCalled();
    expect(tx.providerService.deleteMany).not.toHaveBeenCalled();
    // Reads are scoped to this business only.
    expect(serviceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerProfileId: PROFILE, deletedAt: null } }),
    );
  });

  it("writes every change scoped to the provider", async () => {
    const result = await applyBookingPageChange(
      PROFILE,
      services([
        {
          action: "add",
          name: "Deck stain",
          priceCents: 300,
          pricingType: "per_unit",
          unitLabel: "sq ft",
        },
        { action: "update", service: WASH, priceCents: 27500 },
        { action: "remove", service: "Gutter cleaning" },
      ]),
    );
    expect(result.ok).toBe(true);
    expect(tx.providerService.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerProfileId: PROFILE,
        name: "Deck stain",
        pricingType: "per_unit",
        basePriceCents: 300,
        unitLabel: "sq ft",
        sortOrder: 2,
        isActive: true,
      }),
    });
    expect(tx.providerService.updateMany).toHaveBeenCalledWith({
      where: { id: WASH, providerProfileId: PROFILE },
      data: { basePriceCents: 27500 },
    });
    // No history: removed for good, like the app's delete.
    expect(tx.providerService.deleteMany).toHaveBeenCalledWith({
      where: { id: GUTTER, providerProfileId: PROFILE },
    });
  });

  it("archives a removed service that has past jobs", async () => {
    tx.booking.count.mockResolvedValue(3);
    await applyBookingPageChange(
      PROFILE,
      services([{ action: "remove", service: "Gutter cleaning" }]),
    );
    expect(tx.providerService.deleteMany).not.toHaveBeenCalled();
    expect(tx.providerService.updateMany).toHaveBeenCalledWith({
      where: { id: GUTTER, providerProfileId: PROFILE },
      data: { isActive: false, deletedAt: expect.any(Date) },
    });
  });

  it("cannot touch another business's service by id", async () => {
    // findMany only returns this provider's rows, so a foreign id is unknown.
    const plan = await planBookingPageChange(
      PROFILE,
      services([{ action: "remove", service: "44444444-4444-4444-8444-444444444444" }]),
    );
    expect(plan).toMatchObject({ ok: false, status: 404 });
    // That holds only because the lookup is scoped to this business.
    expect(serviceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: PROFILE, deletedAt: null }),
      }),
    );
    expect(profileFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PROFILE } }),
    );
  });

  it("archives a removed service that is on a past quote, checking only this business's quotes", async () => {
    tx.quoteLineItem.count.mockResolvedValue(1);
    await applyBookingPageChange(PROFILE, services([{ action: "remove", service: "House wash" }]));
    expect(tx.quoteLineItem.count).toHaveBeenCalledWith({
      where: { type: "service", referenceId: WASH, quote: { providerProfileId: PROFILE } },
    });
    expect(tx.providerService.deleteMany).not.toHaveBeenCalled();
    expect(tx.providerService.updateMany).toHaveBeenCalledWith({
      where: { id: WASH, providerProfileId: PROFILE },
      data: { isActive: false, deletedAt: expect.any(Date) },
    });
  });

  it("enforces the app's price rules", async () => {
    const low = await planBookingPageChange(
      PROFILE,
      services([{ action: "add", name: "Tiny", priceCents: 50 }]),
    );
    expect(low).toMatchObject({ ok: false, error: expect.stringContaining("$1") });

    const quoteOnly = await planBookingPageChange(
      PROFILE,
      services([{ action: "add", name: "Roof wash", priceCents: 0, pricingType: "starts_at" }]),
    );
    expect(quoteOnly).toMatchObject({ ok: true, lines: ["Add Roof wash, quote only"] });

    const noUnit = await planBookingPageChange(
      PROFILE,
      services([{ action: "update", service: "House wash", pricingType: "per_unit" }]),
    );
    expect(noUnit).toMatchObject({ ok: false, error: expect.stringContaining("unit") });

    const dup = await planBookingPageChange(
      PROFILE,
      services([{ action: "add", name: "house WASH", priceCents: 1000 }]),
    );
    expect(dup).toMatchObject({ ok: false, error: expect.stringContaining("already") });

    const notInt = await planBookingPageChange(
      PROFILE,
      services([{ action: "add", name: "Odd", priceCents: 10.5 }]),
    );
    expect(notInt.ok).toBe(false);
  });

  it("names the real services when one isn't found", async () => {
    const plan = await planBookingPageChange(
      PROFILE,
      services([{ action: "update", service: "Window cleaning", priceCents: 5000 }]),
    );
    expect(plan).toMatchObject({
      ok: false,
      error: expect.stringContaining("House wash, Gutter cleaning"),
    });
  });

  it("reports no change when nothing differs", async () => {
    const plan = await applyBookingPageChange(
      PROFILE,
      services([{ action: "update", service: "House wash", priceCents: 25000 }]),
    );
    expect(plan).toMatchObject({ ok: true, noChange: true });
    expect(tx.providerService.updateMany).not.toHaveBeenCalled();
  });
});
