// Acceptance tests for the create_job tool.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveCustomer: vi.fn(),
  createJob: vi.fn(),
  prefs: vi.fn(),
}));

vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  resolveCustomer: mocks.resolveCustomer,
  createJob: mocks.createJob,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { providerPreferences: { findUnique: mocks.prefs } },
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn().mockResolvedValue({ state: "NY", businessName: "Haul Away Co" }),
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createJobTool } from "@/lib/tools/provider/create-job";

const handler = (createJobTool as { handler: (i: unknown, o: unknown) => Promise<string> }).handler;

const job = {
  bookingId: "b1",
  jobDayIds: ["d1"],
  customerId: "c-georgia",
  customerName: "Georgia Whitfield",
  serviceMatch: "exact",
  status: "accepted",
  scheduledAt: "2026-11-11T10:00:00.000Z",
  durationMin: 120,
  serviceName: "Moving Help",
  providerServiceId: "s-moving",
  priceCents: 25000,
  address: { line1: "—", line2: null, city: "—", state: "—", zip: "00000" },
  calendarVisible: true,
};

const georgia = {
  customerName: "Ms.Georga",
  service: "moving help",
  startIso: "2026-11-11T10:00:00-05:00",
  durationMinutes: 120,
  priceCents: 25000,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveCustomer.mockResolvedValue({
    ok: true,
    status: 200,
    replayed: false,
    resolution: {
      result: "match",
      matchedOn: "name",
      confidence: "close",
      customer: { id: "c-georgia", name: "Georgia Whitfield", phone: null, email: null, addressLine1: null },
    },
  });
  mocks.createJob.mockResolvedValue({ ok: true, status: 201, replayed: false, job });
  mocks.prefs.mockResolvedValue({ channelPolicy: {} });
});

describe("create_job", () => {
  it("sends the provider's clock face and Georgia's CRM id, never notifies", async () => {
    const out = await handler(georgia, {});
    const [tenant, body] = mocks.createJob.mock.calls[0]!;
    expect(tenant).toBe("tenant-A");
    expect(body).toMatchObject({
      customerId: "c-georgia",
      serviceText: "moving help",
      scheduledAt: "2026-11-11T10:00:00.000Z",
      durationMin: 120,
      priceCents: 25000,
    });
    expect(out).toMatch(/^OK: Added Georgia Whitfield, Moving Help/);
    expect(out).toContain('"customerNotified":null');
    expect(out).toContain('"calendarVisible":true');
  });

  it("a 10pm start comes back as one question and nothing is booked", async () => {
    mocks.createJob.mockResolvedValue({
      ok: false,
      status: 422,
      code: "needs_confirmation",
      error: "Check these details with the owner first",
      body: { issues: [{ code: "night", message: "The start time is between 9pm and 6am." }] },
    });
    const out = await handler({ ...georgia, startIso: "2026-11-11T22:00:00-05:00" }, {});
    expect(out).toMatch(/^ASK FIRST: nothing was booked/);
    expect(out).toContain("did they mean 10am?");
  });

  it("with invites off the job is still added and the reply says so", async () => {
    mocks.prefs.mockResolvedValue({
      channelPolicy: { customerCommunication: { calendarInvites: false } },
    });
    const out = await handler(georgia, {});
    expect(out).toMatch(/^OK:/);
    expect(out).toContain('"blockedBy":"customer_invites_off"');
    expect(out).toMatch(/turned customer invites off/);
  });

  it("two saved Georgias come back as a which-one question", async () => {
    mocks.resolveCustomer.mockResolvedValue({
      ok: true,
      status: 200,
      replayed: false,
      resolution: {
        result: "candidates",
        candidates: [
          { id: "c1", name: "Georgia Whitfield", phone: null, email: null, addressLine1: null },
          { id: "c2", name: "Georgia trujillo", phone: null, email: null, addressLine1: null },
        ],
      },
    });
    const out = await handler(georgia, {});
    expect(out).toContain('"Georgia Whitfield or Georgia trujillo?"');
    expect(mocks.createJob).not.toHaveBeenCalled();
  });

  it("a likely duplicate asks to update the existing job", async () => {
    mocks.createJob.mockResolvedValue({
      ok: false,
      status: 409,
      code: "possible_duplicate",
      error: "This customer already has a job near that time",
      body: { existing: { ...job, bookingId: "b-existing" } },
    });
    const out = await handler(georgia, {});
    expect(out).toMatch(/^ASK FIRST/);
    expect(out).toContain("b-existing");
    expect(out).toContain("Update that one instead?");
  });

  it("two jobs in one request are two calls with distinct keys", async () => {
    await handler(georgia, {});
    await handler(
      { customerName: "Mark L", service: "moving help", startIso: "2026-11-14T12:30:00-05:00", durationMinutes: 60 },
      {},
    );
    const keys = mocks.createJob.mock.calls.map((call) => call[2]);
    expect(new Set(keys).size).toBe(2);
  });

  it("a start with no offset is the provider's clock face, not UTC", async () => {
    await handler({ ...georgia, startIso: "2026-11-11T10:00:00" }, {});
    expect(mocks.createJob.mock.calls[0]![1].scheduledAt).toBe("2026-11-11T10:00:00.000Z");
  });

  it("does not call an unconfirmed write a failure", async () => {
    mocks.createJob.mockResolvedValue({ ok: false, status: 502, code: "unreachable", error: "Village is not answering right now", body: {} });
    const out = await handler(georgia, {});
    expect(out).toContain("It may or may not be on the calendar.");
  });
});
