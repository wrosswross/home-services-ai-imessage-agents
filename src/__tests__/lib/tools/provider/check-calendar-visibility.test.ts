// "I don't see it" is answered from the record and repaired.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ getJobVisibility: vi.fn(), repairJobVisibility: vi.fn() }));

vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  getJobVisibility: mocks.getJobVisibility,
  repairJobVisibility: mocks.repairJobVisibility,
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({ tenantId: "tenant-A", conversationId: "c", mode: "provider_dm", role: "provider" })),
}));

import { checkCalendarVisibility } from "@/lib/tools/provider/check-calendar-visibility";

const handler = (checkCalendarVisibility as { handler: (i: unknown, o: unknown) => Promise<string> }).handler;

const job = (overrides: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  replayed: false,
  job: {
    bookingId: "b1",
    status: "accepted",
    customerId: "c1",
    customerName: "Georgia Whitfield",
    scheduledAt: "2026-11-11T10:00:00.000Z",
    durationMin: 120,
    serviceName: "Moving Help",
    providerServiceId: null,
    priceCents: null,
    address: { line1: "—", line2: null, city: "—", state: "—", zip: "00000" },
    calendarVisible: false,
    reason: "no_job_day",
    jobDays: [],
    ...overrides,
  },
});

beforeEach(() => vi.clearAllMocks());

describe("check_calendar_visibility", () => {
  it("repairs a job with no job day and says it was a glitch on our side", async () => {
    mocks.getJobVisibility.mockResolvedValue(job());
    mocks.repairJobVisibility.mockResolvedValue(job({ calendarVisible: true, reason: null, repaired: true }));
    const out = await handler({ bookingId: "b1" }, {});
    expect(mocks.repairJobVisibility).toHaveBeenCalledWith("tenant-A", "b1");
    expect(out).toContain("Found it: the job wasn't showing because of a glitch on our side.");
    expect(out).toContain("Wed, Nov 11 at 10am");
    expect(out).not.toMatch(/refresh/i);
  });

  it("leaves a healthy job alone", async () => {
    mocks.getJobVisibility.mockResolvedValue(job({ calendarVisible: true, reason: null }));
    const out = await handler({ bookingId: "b1" }, {});
    expect(mocks.repairJobVisibility).not.toHaveBeenCalled();
    expect(out).toContain("is on the calendar");
  });

  it("does not claim a fix that did not take", async () => {
    mocks.getJobVisibility.mockResolvedValue(job());
    mocks.repairJobVisibility.mockResolvedValue({ ok: false, status: 502, code: "failed", error: "x", body: {} });
    expect(await handler({ bookingId: "b1" }, {})).toMatch(/^FAILED:/);
  });
});
