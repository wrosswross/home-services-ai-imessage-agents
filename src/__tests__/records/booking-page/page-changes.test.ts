import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const profileUpdate = vi.fn();
const availabilityFindMany = vi.fn();
const tx = {
  providerProfile: { update: vi.fn() },
  providerServiceLocation: { deleteMany: vi.fn(), createMany: vi.fn() },
  availability: { deleteMany: vi.fn(), createMany: vi.fn() },
};

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: {
      findUnique: (...a: unknown[]) => profileFindUnique(...a),
      update: (...a: unknown[]) => profileUpdate(...a),
    },
    availability: { findMany: (...a: unknown[]) => availabilityFindMany(...a) },
    $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  },
}));

import { applyBookingPageChange, planBookingPageChange } from "@/records/lib/booking-page/changes";

const PROFILE = "11111111-1111-4111-8111-111111111111";
const t = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

beforeEach(() => vi.clearAllMocks());

describe("hours", () => {
  beforeEach(() => {
    availabilityFindMany.mockResolvedValue([
      { dayOfWeek: 1, startTime: t("09:00"), endTime: t("17:00") },
      { dayOfWeek: 6, startTime: t("08:00"), endTime: t("12:00") },
    ]);
  });

  it("previews the days that change and replaces the weekly schedule on apply", async () => {
    const input = [
      { dayOfWeek: 1, start: "08:00", end: "16:00" },
      { dayOfWeek: 2, start: "08:00", end: "16:00" },
    ];
    const plan = await planBookingPageChange(PROFILE, { kind: "hours", input });
    expect(plan).toEqual({
      ok: true,
      noChange: false,
      lines: ["Mon: 9am to 5pm to 8am to 4pm", "Tue: off to 8am to 4pm", "Sat: 8am to 12pm to off"],
    });
    expect(tx.availability.deleteMany).not.toHaveBeenCalled();

    await applyBookingPageChange(PROFILE, { kind: "hours", input });
    expect(availabilityFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { providerProfileId: PROFILE, date: null, isActive: true },
      }),
    );
    expect(tx.availability.deleteMany).toHaveBeenCalledWith({
      where: { providerProfileId: PROFILE, date: null },
    });
    expect(tx.availability.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          providerProfileId: PROFILE,
          dayOfWeek: 1,
          startTime: t("08:00"),
        }),
        expect.objectContaining({ providerProfileId: PROFILE, dayOfWeek: 2, endTime: t("16:00") }),
      ],
    });
  });

  it("rejects overlapping or backwards ranges", async () => {
    const overlap = await planBookingPageChange(PROFILE, {
      kind: "hours",
      input: [
        { dayOfWeek: 1, start: "08:00", end: "12:00" },
        { dayOfWeek: 1, start: "11:00", end: "15:00" },
      ],
    });
    expect(overlap).toMatchObject({ ok: false, error: expect.stringContaining("overlap") });
    const backwards = await planBookingPageChange(PROFILE, {
      kind: "hours",
      input: [{ dayOfWeek: 3, start: "17:00", end: "09:00" }],
    });
    expect(backwards.ok).toBe(false);
  });
});

describe("hours edits from text", () => {
  beforeEach(() => {
    availabilityFindMany.mockResolvedValue([
      { dayOfWeek: 1, startTime: t("09:00"), endTime: t("17:00") },
      { dayOfWeek: 6, startTime: t("08:00"), endTime: t("12:00") },
    ]);
  });

  it("add keeps the saved day and adds the new window", async () => {
    const input = { mode: "add", windows: [{ dayOfWeek: 1, start: "18:00", end: "20:00" }] };
    const plan = await planBookingPageChange(PROFILE, { kind: "hours", input });
    expect(plan).toMatchObject({
      ok: true,
      lines: ["Mon: 9am to 5pm to 9am to 5pm and 6pm to 8pm"],
    });
    await applyBookingPageChange(PROFILE, { kind: "hours", input });
    const rows = tx.availability.createMany.mock.calls[0]![0].data;
    expect(rows).toHaveLength(3);
  });

  it("add refuses a window that overlaps saved hours and says how to replace", async () => {
    const plan = await planBookingPageChange(PROFILE, {
      kind: "hours",
      input: { mode: "add", windows: [{ dayOfWeek: 1, start: "08:00", end: "16:00" }] },
    });
    expect(plan).toMatchObject({ ok: false, error: expect.stringContaining("replace that day") });
  });

  it("replace swaps only the days named and closedDays turns days off", async () => {
    const plan = await planBookingPageChange(PROFILE, {
      kind: "hours",
      input: {
        mode: "replace",
        windows: [{ dayOfWeek: 1, start: "08:00", end: "16:00" }],
        closedDays: [6],
      },
    });
    expect(plan).toMatchObject({
      ok: true,
      lines: ["Mon: 9am to 5pm to 8am to 4pm", "Sat: 8am to 12pm to off"],
    });
  });

  it("starts from per-date hours when there is no weekly schedule, like the app's editor", async () => {
    availabilityFindMany.mockReset();
    availabilityFindMany
      .mockResolvedValueOnce([]) // no weekly rows
      .mockResolvedValueOnce([
        // Two Tuesdays and a Thursday set per date.
        { date: new Date("2026-10-27T00:00:00Z"), startTime: t("10:00"), endTime: t("14:00") },
        { date: new Date("2026-11-03T00:00:00Z"), startTime: t("10:00"), endTime: t("14:00") },
        { date: new Date("2026-10-29T00:00:00Z"), startTime: t("09:00"), endTime: t("12:00") },
      ]);
    const plan = await planBookingPageChange(PROFILE, {
      kind: "hours",
      input: { mode: "add", windows: [{ dayOfWeek: 5, start: "09:00", end: "12:00" }] },
    });
    expect(plan).toEqual({ ok: true, noChange: false, lines: ["Fri: off to 9am to 12pm"] });
  });

  it("answers a clash with a one-off date clearly instead of failing", async () => {
    tx.availability.createMany.mockRejectedValueOnce({ code: "P2002" });
    const result = await applyBookingPageChange(PROFILE, {
      kind: "hours",
      input: [{ dayOfWeek: 2, start: "10:00", end: "14:00" }],
    });
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining("one-off date"),
    });
  });
});

describe("service area", () => {
  beforeEach(() => {
    profileFindUnique.mockResolvedValue({
      neighborhood: "Atlanta",
      serviceAreaZips: ["30305"],
      serviceRadiusMiles: null,
      serviceLocations: [
        {
          label: "Brookhaven, GA, USA",
          placeId: "pl_1",
          latitude: 33.86,
          longitude: -84.33,
          zip: null,
        },
      ],
    });
  });

  it("stores the area, towns, ZIPs and radius the way the profile editor does", async () => {
    const input = {
      area: "Decatur, GA",
      places: ["Decatur", "Brookhaven", "Avondale Estates 30002"],
      zips: ["30030", "30033", "30030"],
      radiusMiles: 10,
    };
    const plan = await planBookingPageChange(PROFILE, { kind: "area", input });
    expect(plan).toMatchObject({
      ok: true,
      lines: [
        "Area: Atlanta to Decatur, GA",
        "Towns on your page: Brookhaven, GA, USA to Decatur; Brookhaven, GA, USA; Avondale Estates 30002",
        "ZIP codes: 30305 to 30030, 30033",
        "Travel radius: none to 10 miles",
      ],
    });

    await applyBookingPageChange(PROFILE, { kind: "area", input });
    expect(tx.providerProfile.update).toHaveBeenCalledWith({
      where: { id: PROFILE },
      data: {
        neighborhood: "Decatur, GA",
        serviceAreaZips: ["30030", "30033"],
        serviceRadiusMiles: 10,
      },
    });
    expect(tx.providerServiceLocation.deleteMany).toHaveBeenCalledWith({
      where: { providerProfileId: PROFILE },
    });
    const rows = tx.providerServiceLocation.createMany.mock.calls[0]![0].data;
    expect(rows).toEqual([
      expect.objectContaining({
        providerProfileId: PROFILE,
        label: "Decatur",
        placeId: null,
        sortOrder: 0,
      }),
      // Same town as before: its map pin is kept.
      expect.objectContaining({ label: "Brookhaven, GA, USA", placeId: "pl_1", sortOrder: 1 }),
      expect.objectContaining({ label: "Avondale Estates 30002", zip: "30002", sortOrder: 2 }),
    ]);
  });

  it("keeps saved towns, map pins, ZIPs and radius when they are left out", async () => {
    // "I travel 20 miles now": only the radius changes.
    const plan = await applyBookingPageChange(PROFILE, {
      kind: "area",
      input: { area: "Atlanta", radiusMiles: 20 },
    });
    expect(plan).toMatchObject({ ok: true, lines: ["Travel radius: none to 20 miles"] });
    expect(tx.providerProfile.update).toHaveBeenCalledWith({
      where: { id: PROFILE },
      data: { serviceRadiusMiles: 20 },
    });
    expect(tx.providerServiceLocation.deleteMany).not.toHaveBeenCalled();
    expect(tx.providerServiceLocation.createMany).not.toHaveBeenCalled();
  });

  it("lists the area as the first town only when no towns are saved", async () => {
    profileFindUnique.mockResolvedValue({
      neighborhood: null,
      serviceAreaZips: [],
      serviceRadiusMiles: null,
      serviceLocations: [],
    });
    await applyBookingPageChange(PROFILE, { kind: "area", input: { area: "Atlanta" } });
    expect(tx.providerServiceLocation.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ providerProfileId: PROFILE, label: "Atlanta", sortOrder: 0 }),
      ],
    });
  });

  it("rejects a bad ZIP", async () => {
    const plan = await planBookingPageChange(PROFILE, {
      kind: "area",
      input: { area: "Decatur", zips: ["3003"] },
    });
    expect(plan).toMatchObject({ ok: false, error: "ZIP codes must be 5 digits." });
  });
});

describe("headline and description", () => {
  beforeEach(() => {
    profileFindUnique.mockResolvedValue({
      storefrontHeadline: "Clean driveways",
      storefrontDescription: null,
    });
  });

  it("previews and saves only the fields that change", async () => {
    const input = { headline: "Clean driveways", description: "Family run since 2019." };
    const plan = await planBookingPageChange(PROFILE, { kind: "text", input });
    expect(plan).toEqual({
      ok: true,
      noChange: false,
      lines: ['Description: empty to "Family run since 2019."'],
    });
    expect(profileUpdate).not.toHaveBeenCalled();
    await applyBookingPageChange(PROFILE, { kind: "text", input });
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: PROFILE },
      data: { storefrontDescription: "Family run since 2019." },
    });
  });

  it("enforces the column limits and clears with an empty string", async () => {
    const long = await planBookingPageChange(PROFILE, {
      kind: "text",
      input: { headline: "x".repeat(201) },
    });
    expect(long).toMatchObject({ ok: false, error: "Keep the headline to 200 characters." });
    const clear = await applyBookingPageChange(PROFILE, { kind: "text", input: { headline: "" } });
    expect(clear).toMatchObject({ ok: true, lines: ['Headline: "Clean driveways" to empty'] });
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: PROFILE },
      data: { storefrontHeadline: null },
    });
  });
});

it("refuses an unknown kind", async () => {
  const plan = await planBookingPageChange(PROFILE, { kind: "logo" as never, input: {} });
  expect(plan.ok).toBe(false);
});
