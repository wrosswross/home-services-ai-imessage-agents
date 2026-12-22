import { beforeEach, describe, expect, it, vi } from "vitest";

const { create, upsert, findUnique, sendPushToUser, providerFindUnique, trackServerEvent } =
  vi.hoisted(() => ({
    create: vi.fn(),
    upsert: vi.fn(),
    findUnique: vi.fn(),
    sendPushToUser: vi.fn(),
    providerFindUnique: vi.fn(),
    trackServerEvent: vi.fn(),
  }));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    notification: { create, upsert, findUnique },
    providerProfile: { findUnique: providerFindUnique },
  },
}));

vi.mock("@/records/lib/push", () => ({
  sendPushToUser,
}));

vi.mock("@/records/lib/posthog/track", () => ({
  trackServerEvent: (...args: unknown[]) => trackServerEvent(...args),
}));

describe("createNotification — push delivery (Capacitor/APNs second channel)", () => {
  beforeEach(() => {
    vi.resetModules();
    [create, upsert, findUnique, sendPushToUser, providerFindUnique, trackServerEvent].forEach(
      (m) => m.mockReset(),
    );
    trackServerEvent.mockResolvedValue(undefined);
  });

  it("creates the in-app row AND fires a push with the same content", async () => {
    create.mockResolvedValueOnce({ id: "n1" });
    sendPushToUser.mockResolvedValueOnce(undefined);
    const { createNotification } = await import("@/records/lib/notifications");

    const result = await createNotification({
      userId: "u1",
      type: "booking_requested",
      title: "New Booking Request",
      body: "Ada wants lawn care.",
      data: { booking_id: "b1" },
    });

    expect(result).toEqual({ id: "n1" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sendPushToUser).toHaveBeenCalledWith({
      userId: "u1",
      title: "New Booking Request",
      body: "Ada wants lawn care.",
      data: { booking_id: "b1" },
    });
    expect(trackServerEvent).not.toHaveBeenCalled();
  });

  it("uses idempotent upsert and does NOT push on the dedupKey path (avoids cron re-run push spam)", async () => {
    upsert.mockResolvedValueOnce({ id: "n-dedup" });
    const { createNotification } = await import("@/records/lib/notifications");

    const result = await createNotification({
      userId: "u1",
      type: "job_starts_soon",
      title: "Job soon",
      body: "Starts in 1h",
      dedupKey: "job_starts_soon:b1:2026-06-25T12:00:00Z",
    });

    expect(result).toEqual({ id: "n-dedup" });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupKey: "job_starts_soon:b1:2026-06-25T12:00:00Z" },
      }),
    );
    expect(create).not.toHaveBeenCalled();
    expect(sendPushToUser).not.toHaveBeenCalled();
  });

  it("pushes on first create when pushOnCreate is set, and stays silent on a later run", async () => {
    findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "n-existing" });
    create.mockResolvedValueOnce({ id: "n-new" });
    sendPushToUser.mockResolvedValueOnce(undefined);
    const { createNotification } = await import("@/records/lib/notifications");

    const first = await createNotification({
      userId: "u1",
      type: "job_starts_soon",
      title: "Job soon",
      body: "Starts in 30m",
      dedupKey: "job_starts_soon:jd1",
      pushOnCreate: true,
    });
    expect(first).toEqual({ id: "n-new" });
    expect(sendPushToUser).toHaveBeenCalledTimes(1);

    const second = await createNotification({
      userId: "u1",
      type: "job_starts_soon",
      title: "Job soon",
      body: "Starts in 30m",
      dedupKey: "job_starts_soon:jd1",
      pushOnCreate: true,
    });
    expect(second).toEqual({ id: "n-existing" });
    expect(sendPushToUser).toHaveBeenCalledTimes(1);
  });

  it("still creates the in-app row when push delivery throws (best-effort push)", async () => {
    create.mockResolvedValueOnce({ id: "n2" });
    sendPushToUser.mockRejectedValueOnce(new Error("APNs down"));
    const { createNotification } = await import("@/records/lib/notifications");

    const result = await createNotification({
      userId: "u1",
      type: "invoice_viewed",
      title: "Invoice Opened",
      body: "Ada viewed invoice #12.",
      data: { invoice_id: "i1" },
    });

    expect(result).toEqual({ id: "n2" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("mirrors invoice_paid into PostHog with provider group and cents props", async () => {
    create.mockResolvedValueOnce({ id: "n3" });
    sendPushToUser.mockResolvedValueOnce(undefined);
    providerFindUnique.mockResolvedValueOnce({ id: "p1" });
    const { createNotification } = await import("@/records/lib/notifications");

    await createNotification({
      userId: "u1",
      type: "invoice_paid",
      title: "Invoice Paid",
      body: "Ada paid.",
      data: {
        invoice_id: "i1",
        invoice_number: "INV-1",
        total_cents: 12500,
        tip_cents: 500,
      },
    });

    expect(trackServerEvent).toHaveBeenCalledWith({
      distinctId: "u1",
      event: "invoice_paid",
      providerProfileId: "p1",
      properties: {
        invoice_id: "i1",
        invoice_number: "INV-1",
        total_cents: 12500,
        tip_cents: 500,
      },
    });
  });
});
