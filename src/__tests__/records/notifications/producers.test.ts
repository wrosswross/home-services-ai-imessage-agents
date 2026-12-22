import { beforeEach, describe, expect, it, vi } from "vitest";

const bookingFindMany = vi.fn();
const jobDayFindMany = vi.fn();
const invoiceFindMany = vi.fn();
const invoiceUpdate = vi.fn();
const crewDispatchFindUnique = vi.fn();
const notificationCreate = vi.fn();
const notificationUpsert = vi.fn();
const signedCommsFetch = vi.fn();
const isBookingCustomerCommunicationEnabledViaComms = vi.fn();
const resolveBookingCustomerCommunicationViaComms = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: { findMany: bookingFindMany },
    jobDay: { findMany: jobDayFindMany },
    invoice: { findMany: invoiceFindMany, update: invoiceUpdate },
    crewDispatch: { findUnique: crewDispatchFindUnique },
    notification: {
      create: notificationCreate,
      upsert: notificationUpsert,
      findUnique: vi.fn().mockResolvedValue(null),
    },
  },
}));

vi.mock("@/records/lib/push", () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/records/lib/comms/server", () => ({
  signedCommsFetch: (...args: unknown[]) => signedCommsFetch(...args),
  isBookingCustomerCommunicationEnabledViaComms: (...args: unknown[]) =>
    isBookingCustomerCommunicationEnabledViaComms(...args),
  resolveBookingCustomerCommunicationViaComms: (...args: unknown[]) =>
    resolveBookingCustomerCommunicationViaComms(...args),
  CommsNotConfiguredError: class CommsNotConfiguredError extends Error {
    constructor() {
      super("Comms is not configured");
      this.name = "CommsNotConfiguredError";
    }
  },
}));

const FIXED_NOW = new Date("2026-05-17T12:00:00.000Z");
// Job start times are wall clock (see src/lib/calendar/wall-clock.ts): a 12:32pm
// Chicago job is stored as 12:32Z but starts at 17:32Z (CDT, UTC-5).
const CHICAGO_NOW = new Date("2026-05-17T17:00:00.000Z");

describe("notification producers", () => {
  beforeEach(() => {
    vi.resetModules();
    [
      bookingFindMany,
      jobDayFindMany,
      invoiceFindMany,
      invoiceUpdate,
      crewDispatchFindUnique,
      notificationCreate,
      notificationUpsert,
      signedCommsFetch,
      isBookingCustomerCommunicationEnabledViaComms,
      resolveBookingCustomerCommunicationViaComms,
    ].forEach((m) => m.mockReset());
    notificationUpsert.mockResolvedValue({ id: "n1" });
    notificationCreate.mockResolvedValue({ id: "n1" });
    signedCommsFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    isBookingCustomerCommunicationEnabledViaComms.mockResolvedValue(true);
    resolveBookingCustomerCommunicationViaComms.mockResolvedValue({
      enabled: true,
      bodyOverride: null,
    });
  });

  describe("produceJobStartsSoon", () => {
    it("queries the 30–60 min window with active statuses", async () => {
      jobDayFindMany.mockResolvedValueOnce([
        {
          id: "jd1",
          startsAt: new Date("2026-05-17T12:32:00.000Z"),
          booking: {
            id: "b1",
            addressLine1: "Elm Street, 68A",
            customerPhone: null,
            customerName: null,
            providerProfileId: "p1",
            providerProfile: {
              userId: "u1",
              timezone: "America/Chicago",
              businessName: "Avery's Home Services",
            },
            providerService: { name: "Snow cleanup" },
            serviceOffering: { serviceCategory: { name: "Snow" } },
          },
        },
      ]);

      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");
      const result = await produceJobStartsSoon(CHICAGO_NOW);

      expect(result).toEqual({ produced: 1 });
      const where = jobDayFindMany.mock.calls[0]![0].where;
      // Candidate range covers every zone (UTC-12 to UTC+14); the real 30-60
      // minute window is applied per provider zone after the query.
      expect(where.startsAt.gte).toEqual(new Date("2026-05-17T05:30:00.000Z"));
      expect(where.startsAt.lt).toEqual(new Date("2026-05-18T08:00:00.000Z"));
      expect(where.status.in).toEqual(["not_started", "in_progress"]);
      expect(where.booking.status.in).toEqual([
        "accepted",
        "in_progress",
        "requested",
        "confirmed",
      ]);

      const arg = notificationCreate.mock.calls[0]![0];
      expect(arg.data.type).toBe("job_starts_soon");
      expect(arg.data.body).toBe(
        "Snow cleanup starts at 12:32pm CT. Address: Elm Street, 68A. https://maps.apple.com/?q=Elm%20Street%2C%2068A",
      );
      // Dedup key is per JobDay so day 2+ of a multi-day job still fires.
      expect(arg.data.dedupKey).toBe("job_starts_soon:jd1");
    });

    it("fires 30 minutes before the real start, not the stored wall-clock value", async () => {
      const nineAmEastern = {
        id: "jd-ny",
        startsAt: new Date("2026-10-02T09:00:00.000Z"),
        booking: {
          id: "b-ny",
          addressLine1: "15 Java St",
          customerPhone: null,
          customerName: null,
          providerProfileId: "p1",
          providerProfile: {
            userId: "u1",
            timezone: "America/New_York",
            businessName: "Avery's Home Services",
          },
          providerService: { name: "Pressure Washing" },
          serviceOffering: null,
        },
      };
      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");

      // 4:30 AM EDT: the old code fired here.
      jobDayFindMany.mockResolvedValueOnce([nineAmEastern]);
      await expect(produceJobStartsSoon(new Date("2026-10-02T08:30:00.000Z"))).resolves.toEqual({
        produced: 0,
      });

      // 8:28 AM EDT: inside the 30-60 minute window.
      jobDayFindMany.mockResolvedValueOnce([nineAmEastern]);
      await expect(produceJobStartsSoon(new Date("2026-10-02T12:28:00.000Z"))).resolves.toEqual({
        produced: 1,
      });
    });

    it("keeps a 2:30pm wall-clock label in California and tags PT", async () => {
      jobDayFindMany.mockResolvedValueOnce([
        {
          id: "jd-ca",
          startsAt: new Date("2026-09-05T14:30:00.000Z"),
          booking: {
            id: "b-ca",
            addressLine1: "240 Laurel Circle",
            city: "Roswell",
            state: "GA",
            zip: "30076",
            customerPhone: null,
            customerName: null,
            providerProfileId: "p1",
            providerProfile: {
              userId: "u1",
              timezone: "America/Los_Angeles",
              businessName: "Haul Away Co",
            },
            providerService: { name: "Moving Help" },
            serviceOffering: null,
          },
        },
      ]);

      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");
      await produceJobStartsSoon(new Date("2026-09-05T21:00:00.000Z"));

      const arg = notificationCreate.mock.calls[0]![0];
      expect(arg.data.body).toBe(
        "Moving Help starts at 2:30pm PT. Address: 240 Laurel Circle, Roswell, GA 30076. https://maps.apple.com/?q=240%20Laurel%20Circle%2C%20Roswell%2C%20GA%2030076",
      );
      expect(arg.data.body).not.toContain("7:30am");
    });

    it("falls back to the default provider timezone when the stored zone is invalid", async () => {
      jobDayFindMany.mockResolvedValueOnce([
        {
          id: "jd-fallback",
          startsAt: new Date("2026-05-17T12:32:00.000Z"),
          booking: {
            id: "b-fallback",
            addressLine1: "1 Main St",
            customerPhone: null,
            customerName: null,
            providerProfileId: "p1",
            providerProfile: {
              userId: "u1",
              timezone: "Not/A_Timezone",
              businessName: "Avery's Home Services",
            },
            providerService: { name: "Lawn care" },
            serviceOffering: null,
          },
        },
      ]);

      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");
      await produceJobStartsSoon(FIXED_NOW);

      const arg = notificationCreate.mock.calls[0]![0];
      expect(arg.data.body).toBe(
        "Lawn care starts at 12:32pm. Address: 1 Main St. https://maps.apple.com/?q=1%20Main%20St",
      );
    });

    it("does not text the customer when 30-minute reminders are disabled", async () => {
      resolveBookingCustomerCommunicationViaComms.mockResolvedValueOnce({
        enabled: false,
        bodyOverride: null,
      });
      jobDayFindMany.mockResolvedValueOnce([
        {
          id: "jd1",
          startsAt: new Date("2026-05-17T12:32:00.000Z"),
          booking: {
            id: "b1",
            addressLine1: "Elm Street, 68A",
            customerPhone: "+15551234567",
            customerName: "Ada",
            providerProfileId: "p1",
            providerProfile: {
              userId: "u1",
              timezone: "America/Chicago",
              businessName: "Avery's Home Services",
            },
            providerService: { name: "Snow cleanup" },
            serviceOffering: null,
          },
        },
      ]);

      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");
      const result = await produceJobStartsSoon(CHICAGO_NOW);

      expect(result).toEqual({ produced: 1 });
      expect(resolveBookingCustomerCommunicationViaComms).toHaveBeenCalledWith(
        "p1",
        "b1",
        "appointmentReminders30m",
        true,
      );
      expect(signedCommsFetch).not.toHaveBeenCalled();
    });

    it("POSTs starts_soon customer SMS with the shared customer-status key", async () => {
      jobDayFindMany.mockResolvedValueOnce([
        {
          id: "jd1",
          startsAt: new Date("2026-05-17T12:32:00.000Z"),
          booking: {
            id: "b1",
            addressLine1: "Elm Street, 68A",
            customerPhone: "+14041000001",
            customerName: "Ada",
            providerProfileId: "p1",
            providerProfile: {
              userId: "u1",
              timezone: "America/Chicago",
              businessName: "Avery's Home Services",
            },
            providerService: { name: "Snow cleanup" },
            serviceOffering: null,
          },
        },
      ]);

      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");
      const result = await produceJobStartsSoon(CHICAGO_NOW);

      expect(result).toEqual({ produced: 1 });
      expect(signedCommsFetch).toHaveBeenCalledWith(
        "p1",
        "/api/inbox/customer-sms",
        expect.objectContaining({ method: "POST" }),
      );
      const [, , init] = signedCommsFetch.mock.calls[0] as [string, string, { body: string }];
      expect(JSON.parse(init.body)).toEqual({
        phoneE164: "+14041000001",
        body: "Hi Ada, Avery's Home Services will arrive at Elm Street, 68A around 12:32pm CT today for Snow cleanup. https://maps.apple.com/?q=Elm%20Street%2C%2068A",
        idempotencyKey: "customer-status:b1:starts_soon",
        eventKind: "starts_soon",
        bookingId: "b1",
      });
      // In-app notification still dedups on JobDay, not booking.
      expect(notificationCreate.mock.calls[0]![0].data.dedupKey).toBe("job_starts_soon:jd1");
    });

    it("does not text reserved 555 screenshot numbers even when reminders are on", async () => {
      resolveBookingCustomerCommunicationViaComms.mockResolvedValueOnce({
        enabled: true,
        bodyOverride: null,
      });
      jobDayFindMany.mockResolvedValueOnce([
        {
          id: "jd1",
          startsAt: new Date("2026-05-17T12:32:00.000Z"),
          booking: {
            id: "b1",
            addressLine1: "1207 Adair Ave",
            customerPhone: "+14045550118",
            customerName: "Marcus Ellery",
            providerProfileId: "p1",
            providerProfile: {
              userId: "u1",
              timezone: "America/Chicago",
              businessName: "Avery's Home Services",
            },
            providerService: { name: "Pressure washing" },
            serviceOffering: null,
          },
        },
      ]);

      const { produceJobStartsSoon } = await import("@/records/lib/notifications-producers");
      const result = await produceJobStartsSoon(CHICAGO_NOW);

      expect(result).toEqual({ produced: 1 });
      expect(signedCommsFetch).not.toHaveBeenCalled();
    });
  });

  describe("producePaymentOverdue", () => {
    it("uses status in [sent,viewed] AND createdAt < now-30d, no status flip", async () => {
      invoiceFindMany.mockResolvedValueOnce([
        {
          id: "inv1",
          invoiceNumber: "C - 2204/35",
          customerName: "Ada",
          providerProfile: { userId: "u1" },
        },
      ]);

      const { producePaymentOverdue } = await import("@/records/lib/notifications-producers");
      const result = await producePaymentOverdue(FIXED_NOW);

      expect(result).toEqual({ produced: 1 });
      const where = invoiceFindMany.mock.calls[0]![0].where;
      expect(where.status).toEqual({ in: ["sent", "viewed"] });
      expect(where.paidAt).toBeNull();
      expect(where.createdAt.lt).toEqual(new Date("2026-04-17T12:00:00.000Z"));
      // Autopay still retrying the saved card: not overdue.
      expect(where.autopayStatus).toEqual({ notIn: ["scheduled", "processing"] });
      expect(invoiceUpdate).not.toHaveBeenCalled();

      const arg = notificationUpsert.mock.calls[0]![0];
      expect(arg.create.type).toBe("payment_overdue");
      expect(arg.create.body).toBe("Invoice #C - 2204/35 for Ada is still unpaid.");
      expect(arg.where.dedupKey).toBe("payment_overdue:inv1");
    });

    it("never nags about an imported invoice", async () => {
      invoiceFindMany.mockResolvedValueOnce([
        {
          id: "inv-imp",
          invoiceNumber: "IMP-501",
          customerName: "Dana",
          source: "import",
          importBatchId: "b1",
          providerProfile: { userId: "u1" },
        },
        {
          id: "inv2",
          invoiceNumber: "1002",
          customerName: "Bo",
          source: "manual",
          importBatchId: null,
          providerProfile: { userId: "u1" },
        },
      ]);
      const { producePaymentOverdue } = await import("@/records/lib/notifications-producers");
      const result = await producePaymentOverdue(FIXED_NOW);
      expect(result).toEqual({ produced: 1 });
      expect(notificationUpsert.mock.calls.map((c) => c[0].where.dedupKey)).toEqual([
        "payment_overdue:inv2",
      ]);
    });
  });

  describe("produceAssignmentNeeded", () => {
    it("scans now → now+24h with no crew dispatch", async () => {
      bookingFindMany.mockResolvedValueOnce([
        {
          id: "b9",
          addressLine1: "1 Main",
          scheduledAt: new Date("2026-05-17T20:00:00.000Z"),
          providerProfile: { userId: "u1" },
          providerService: { name: "Walkway Cleaning" },
          serviceOffering: { serviceCategory: { name: "Cleaning" } },
        },
      ]);

      const { produceAssignmentNeeded } = await import("@/records/lib/notifications-producers");
      const result = await produceAssignmentNeeded(FIXED_NOW);

      expect(result).toEqual({ produced: 1 });
      const where = bookingFindMany.mock.calls[0]![0].where;
      expect(where.scheduledAt.gte).toEqual(FIXED_NOW);
      expect(where.scheduledAt.lt).toEqual(new Date("2026-05-18T12:00:00.000Z"));
      expect(where.crewDispatches).toEqual({ none: {} });

      const arg = notificationUpsert.mock.calls[0]![0];
      expect(arg.create.type).toBe("assignment_needed");
      expect(arg.create.body).toBe("Walkway Cleaning still needs assignment for today's schedule.");
    });
  });

  describe("produceCrewOnEta", () => {
    it("no-ops when the dispatch is not en_route", async () => {
      crewDispatchFindUnique.mockResolvedValueOnce({
        id: "d1",
        dispatchStatus: "accepted",
      });

      const { produceCrewOnEta } = await import("@/records/lib/notifications-producers");
      const result = await produceCrewOnEta("d1");

      expect(result).toEqual({ produced: 0 });
      expect(notificationUpsert).not.toHaveBeenCalled();
      expect(signedCommsFetch).not.toHaveBeenCalled();
    });

    it("notifies the customer + sends customer-sms when en_route", async () => {
      crewDispatchFindUnique.mockResolvedValueOnce({
        id: "d1",
        providerProfileId: "pp1",
        dispatchStatus: "en_route",
        scheduledAt: new Date("2026-05-17T10:30:00.000Z"),
        jobDescription: "Snow Removal",
        crewMember: { name: "Avery" },
        providerProfile: {
          userId: "prov1",
          timezone: "America/Los_Angeles",
          businessName: "Avery's",
        },
        booking: {
          id: "b1",
          customerProfile: {
            userId: "cust1",
            user: { phone: "+15551234" },
          },
        },
      });

      const { produceCrewOnEta } = await import("@/records/lib/notifications-producers");
      const result = await produceCrewOnEta("d1");

      expect(result).toEqual({ produced: 1 });
      const arg = notificationUpsert.mock.calls[0]![0];
      expect(arg.create.userId).toBe("cust1");
      expect(arg.create.type).toBe("crew_on_eta");
      expect(arg.create.body).toBe("Avery is on the way to the 10:30am PT Snow Removal job.");
      expect(arg.where.dedupKey).toBe("crew_on_eta:d1");
      const [, , init] = signedCommsFetch.mock.calls[0] as [string, string, { body: string }];
      expect(JSON.parse(init.body)).toEqual({
        phoneE164: "+15551234",
        body: "Avery's is on the way.",
        idempotencyKey: "customer-status:b1:on_the_way",
        eventKind: "on_the_way",
        bookingId: "b1",
      });
    });

    it("uses the same on_the_way customer-status key as /api/jobs/[id]/eta", async () => {
      crewDispatchFindUnique.mockResolvedValueOnce({
        id: "d1",
        providerProfileId: "pp1",
        dispatchStatus: "en_route",
        scheduledAt: new Date("2026-05-17T10:30:00.000Z"),
        jobDescription: "Snow Removal",
        crewMember: { name: "Avery" },
        providerProfile: {
          userId: "prov1",
          timezone: "America/Los_Angeles",
          businessName: "Avery's",
        },
        booking: {
          id: "b1",
          customerProfile: {
            userId: "cust1",
            user: { phone: "+15551234" },
          },
        },
      });

      const { produceCrewOnEta } = await import("@/records/lib/notifications-producers");
      await produceCrewOnEta("d1");

      const [, , init] = signedCommsFetch.mock.calls[0] as [string, string, { body: string }];
      const posted = JSON.parse(init.body) as { idempotencyKey: string; eventKind: string };
      // Same booking + event as jobs/eta on_my_way: a second trigger is a no-op.
      expect(posted.idempotencyKey).toBe("customer-status:b1:on_the_way");
      expect(posted.eventKind).toBe("on_the_way");
    });

    it("does not throw when customer-sms delivery fails", async () => {
      crewDispatchFindUnique.mockResolvedValueOnce({
        id: "d1",
        providerProfileId: "pp1",
        dispatchStatus: "en_route",
        scheduledAt: new Date("2026-05-17T10:30:00.000Z"),
        jobDescription: "Snow Removal",
        crewMember: { name: "Avery" },
        providerProfile: { userId: "prov1", timezone: "America/Los_Angeles" },
        booking: {
          id: "b1",
          customerProfile: {
            userId: "cust1",
            user: { phone: "+15551234" },
          },
        },
      });
      signedCommsFetch.mockRejectedValueOnce(new Error("comms down"));
      vi.spyOn(console, "error").mockImplementation(() => {});

      const { produceCrewOnEta } = await import("@/records/lib/notifications-producers");
      const result = await produceCrewOnEta("d1");

      expect(result).toEqual({ produced: 1 });
    });
  });
});
