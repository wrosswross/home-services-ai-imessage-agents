// Agent-booked visits go on the calendar through Village.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  createJob: vi.fn(),
  updateJob: vi.fn(),
  getJobVisibility: vi.fn(),
  lookupCrm: vi.fn(),
  findProfileId: vi.fn(),
  findPrior: vi.fn(),
  resolveService: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  createJob: mocks.createJob,
  updateJob: mocks.updateJob,
  getJobVisibility: mocks.getJobVisibility,
}));
vi.mock("@/lib/provider/public-write", () => ({
  findPriorBookingForInvite: mocks.findPrior,
  resolveProviderServiceForInvite: mocks.resolveService,
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
}));
vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomerFromCrm: mocks.lookupCrm,
  findExistingCustomerProfileId: mocks.findProfileId,
}));

import {
  customerNameFromInvite,
  syncBookingFromCalendarInvite,
} from "@/lib/calendar/sync-booking-from-invite";

const snapshot = {
  scheduledAt: "2099-06-05T14:00:00.000Z",
  durationMin: 60,
  serviceName: "Quote visit",
  providerServiceId: null,
  priceCents: null,
  address: { line1: "—", line2: null, city: "—", state: "—", zip: "00000" },
};

function visible(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 200,
    replayed: false,
    job: {
      ...snapshot,
      bookingId: "b1",
      status: "accepted",
      customerId: "c1",
      customerName: "Nora Flanagan",
      scheduledAt: "2099-06-05T08:00:00.000Z",
      durationMin: 120,
      calendarVisible: true,
      reason: null,
      jobDays: [],
      ...overrides,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getJobVisibility.mockResolvedValue(visible());
  mocks.lookupCrm.mockResolvedValue([]);
  mocks.findProfileId.mockResolvedValue(null);
  mocks.findPrior.mockResolvedValue(null);
  mocks.resolveService.mockResolvedValue({ id: null, categoryId: null });
  mocks.createJob.mockResolvedValue({
    ok: true,
    status: 201,
    replayed: false,
    job: { ...snapshot, bookingId: "booking-created", jobDayIds: ["d1"], calendarVisible: true },
  });
  mocks.updateJob.mockResolvedValue({
    ok: true,
    status: 200,
    replayed: false,
    job: { bookingId: "b1", before: snapshot, after: snapshot, changed: [], calendarVisible: true },
  });
});

const base = {
  tenantId: "tenant-A",
  title: "Quote visit - Nora Flanagan",
  startIso: "2099-06-05T14:00:00-04:00",
  durationMinutes: 60,
  attendeeEmails: [] as string[],
};

describe("customerNameFromInvite", () => {
  it("strips Quote visit prefix", () => {
    expect(customerNameFromInvite("Quote visit - Nora Flanagan", [])).toBe("Nora Flanagan");
  });

  it("keeps only the person's part of a '<>' invite title", () => {
    expect(customerNameFromInvite("Georgia Whitfield <> Haul Away Co and Moving", [])).toBe("Georgia Whitfield");
  });
});

describe("syncBookingFromCalendarInvite", () => {
  it("sends the provider's clock face (2 PM ET is 14:00Z) and reports the saved job", async () => {
    const out = await syncBookingFromCalendarInvite(base);
    expect(out).toEqual({ status: "saved", bookingId: "booking-created", created: true, calendarVisible: true });
    const body = mocks.createJob.mock.calls[0]![1];
    expect(body.scheduledAt).toBe("2099-06-05T14:00:00.000Z");
    expect(body.durationMin).toBe(60);
    expect(body.customerName).toBe("Nora Flanagan");
  });

  it("moves a linked job instead of creating one", async () => {
    const out = await syncBookingFromCalendarInvite({
      ...base,
      existingBookingId: "b1",
      startIso: "2099-06-05T09:30:00-07:00",
    });
    expect(mocks.createJob).not.toHaveBeenCalled();
    expect(mocks.updateJob).toHaveBeenCalledWith(
      "tenant-A",
      "b1",
      { scheduledAt: "2099-06-05T12:30:00.000Z", durationMin: 60 },
      expect.any(String),
    );
    expect(out).toMatchObject({ status: "saved", bookingId: "b1", created: false });
  });

  it("does not treat the default '<>' title as a service name", async () => {
    await syncBookingFromCalendarInvite({ ...base, title: "Nora <> Acme Lawn Care" });
    const body = mocks.createJob.mock.calls[0]![1];
    expect(body).not.toHaveProperty("serviceText");
    expect(body.customServiceName).toBe("Appointment");
  });

  it("uses the owner's words for the service when given", async () => {
    await syncBookingFromCalendarInvite({ ...base, title: "Georgia <> Haul Away Co", serviceText: "moving help" });
    expect(mocks.createJob.mock.calls[0]![1].serviceText).toBe("moving help");
  });

  it("carries the customer's last service and price forward", async () => {
    mocks.findPrior.mockResolvedValue({ active_service_id: "svc-1", custom_service_name: null, quoted_amount_cents: 9000 });
    await syncBookingFromCalendarInvite({ ...base, title: "Nora <> Acme", customerId: "c1" });
    expect(mocks.createJob.mock.calls[0]![1]).toMatchObject({ providerServiceId: "svc-1", priceCents: 9000 });
  });

  it("stamps a caller-supplied customer and prefers the thread's phone over a CRM guess", async () => {
    mocks.lookupCrm.mockResolvedValue([{ phone: "+15555550000", crmCustomerId: "crm-1", addressLine1: null }]);
    await syncBookingFromCalendarInvite({ ...base, customerName: "Bradley", customerPhone: "+15555550101" });
    expect(mocks.createJob.mock.calls[0]![1]).toMatchObject({
      customerName: "Bradley",
      customerPhone: "+15555550101",
      customerId: "crm-1",
    });
  });

  it("hydrates the address from a single CRM match", async () => {
    mocks.lookupCrm.mockResolvedValue([
      { phone: null, crmCustomerId: "crm-1", addressLine1: "1 Main St", city: "Albany", state: "NY", zip: "12207" },
    ]);
    await syncBookingFromCalendarInvite(base);
    expect(mocks.createJob.mock.calls[0]![1].address).toEqual({
      line1: "1 Main St",
      city: "Albany",
      state: "NY",
      zip: "12207",
    });
  });

  it("returns Village's question instead of writing", async () => {
    mocks.createJob.mockResolvedValue({
      ok: false,
      status: 422,
      code: "needs_confirmation",
      error: "Check",
      body: { issues: [{ code: "night", message: "x" }] },
    });
    const out = await syncBookingFromCalendarInvite(base);
    expect(out).toMatchObject({ status: "ask", code: "needs_confirmation" });
    if (out.status === "ask") expect(out.message).toMatch(/^ASK FIRST/);
  });

  it("reports a failure without claiming a booking", async () => {
    mocks.createJob.mockResolvedValue({ ok: false, status: 502, code: "unreachable", error: "Village is not answering right now", body: {} });
    expect(await syncBookingFromCalendarInvite(base)).toEqual({
      status: "failed",
      message: "Village is not answering right now",
    });
  });

  it("leaves a job create_job just made alone: same time, defaulted length (no 60-minute cut)", async () => {
    mocks.getJobVisibility.mockResolvedValue(visible({ scheduledAt: "2099-06-05T14:00:00.000Z", durationMin: 120 }));
    const out = await syncBookingFromCalendarInvite({
      ...base,
      existingBookingId: "b1",
      customerName: "Nora",
      durationWasDefaulted: true,
    });
    expect(mocks.updateJob).not.toHaveBeenCalled();
    expect(out).toMatchObject({ status: "saved", bookingId: "b1", created: false });
  });

  it("keeps the job's own length when the caller only defaulted it", async () => {
    await syncBookingFromCalendarInvite({ ...base, existingBookingId: "b1", durationWasDefaulted: true });
    expect(mocks.updateJob.mock.calls[0]![2]).toEqual({ scheduledAt: "2099-06-05T14:00:00.000Z" });
  });

  it("refuses to move another customer's job it was explicitly handed", async () => {
    const out = await syncBookingFromCalendarInvite({ ...base, existingBookingId: "b1", customerName: "Remy" });
    expect(out).toEqual({ status: "failed", message: "that booking is Nora Flanagan's job, not Remy's" });
    expect(mocks.updateJob).not.toHaveBeenCalled();
  });

  it("drops a guessed booking id that belongs to someone else and books new", async () => {
    await syncBookingFromCalendarInvite({ ...base, existingBookingId: "b1", existingIsGuess: true, customerName: "Remy" });
    expect(mocks.updateJob).not.toHaveBeenCalled();
    expect(mocks.createJob).toHaveBeenCalledOnce();
  });

  it("words a refused move as a move, not a booking", async () => {
    mocks.updateJob.mockResolvedValue({
      ok: false,
      status: 422,
      code: "needs_confirmation",
      error: "Check",
      body: { issues: [{ code: "night", message: "x" }] },
    });
    const out = await syncBookingFromCalendarInvite({ ...base, existingBookingId: "b1", startIso: "2099-06-05T22:00:00-04:00" });
    if (out.status !== "ask") throw new Error("expected ask");
    expect(out.message).toMatch(/^ASK FIRST: the job was not moved/);
    expect(out.message).toContain("did they mean 10am?");
  });
});
