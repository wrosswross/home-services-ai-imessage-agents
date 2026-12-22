import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindJobDetails = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/job-detail", () => ({
  findJobDetails: (...args: unknown[]) => mockFindJobDetails(...args),
}));
vi.mock("@/lib/scheduling/timezone", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scheduling/timezone")>()),
  getProviderTimezone: vi.fn(async () => "America/New_York"),
}));
vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import type { JobDetail } from "@/lib/provider/job-detail";
import {
  buildJobRecordCard,
  getJobDetail,
  jobNextSteps,
  wallClockNow,
} from "@/lib/tools/provider/get-job-detail";

import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const rawHandler = (getJobDetail as { handler: (i: unknown, o: unknown) => Promise<unknown> })
  .handler;
const handler = async (input: unknown, opts: unknown): Promise<string> =>
  normalizeToolHandlerResult(await rawHandler(input, opts)).text;

// Wall clock 8:30 PM Oct 22 (booking times are wall-clock digits in UTC fields).
const WALL_NOW = new Date(Date.UTC(2026, 9, 22, 20, 30));

function job(overrides: Partial<JobDetail> = {}): JobDetail {
  return {
    id: "5a3e0000-0000-4000-8000-000000000004",
    status: "completed",
    scheduledAt: new Date(Date.UTC(2026, 9, 22, 9, 0)),
    durationMin: 60,
    customerName: "Bryce Tran",
    customerPhone: "+14251000001",
    serviceName: "Half-trailer haul off",
    address: "76 Cedar Avenue, Brooklyn, NY",
    priceCents: 70000,
    completedAt: null,
    quoteStatus: null,
    invoice: null,
    reviewRequestedAt: null,
    reviewRating: null,
    crewNames: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCtx.mockReturnValue({ tenantId: "tenant-A", conversationId: "c1" });
});

describe("jobNextSteps", () => {
  it("finished job with no invoice: offer to draft it at the job price, linked to the job", () => {
    const steps = jobNextSteps(job(), WALL_NOW);
    expect(steps[0]).toMatch(/No invoice yet. Offer to draft one for \$700/);
    expect(steps[0]).toContain("bookingId 5a3e0000-0000-4000-8000-000000000004");
    expect(steps[1]).toMatch(/No review request yet/);
  });

  it("drafted invoice: offer to send it with its token", () => {
    const steps = jobNextSteps(
      job({
        invoice: {
          id: "i1",
          number: "VLG-0042",
          status: "draft",
          totalCents: 70000,
          token: "tok-1",
          sentAt: null,
          paidAt: null,
        },
      }),
      WALL_NOW,
    );
    expect(steps[0]).toMatch(/VLG-0042 for \$700 is drafted but not sent.*send_invoice, token tok-1/);
  });

  it("sent and unpaid: offer a reminder or record a payment", () => {
    const steps = jobNextSteps(
      job({
        invoice: {
          id: "i1",
          number: "VLG-0042",
          status: "sent",
          totalCents: 70000,
          token: "tok-1",
          sentAt: new Date(Date.UTC(2026, 9, 20)),
          paidAt: null,
        },
        reviewRequestedAt: new Date(Date.UTC(2026, 9, 21)),
      }),
      WALL_NOW,
    );
    expect(steps[0]).toMatch(/sent Oct 20 and isn't paid.*record_payment/);
    expect(steps[1]).toMatch(/Review requested Oct 21; no review yet/);
  });

  it("past visit not marked done: ask, then mark it done", () => {
    const steps = jobNextSteps(job({ status: "accepted" }), WALL_NOW);
    expect(steps[0]).toMatch(/visit time has passed.*mark_job_status job_complete/);
  });

  it("upcoming visit with no crew and no price", () => {
    const steps = jobNextSteps(
      job({ status: "accepted", scheduledAt: new Date(Date.UTC(2026, 9, 24, 9)), priceCents: null }),
      WALL_NOW,
    );
    expect(steps.join(" ")).toMatch(/No crew on it/);
    expect(steps.join(" ")).toMatch(/No price on the job yet.*update_job_price/);
  });
});

describe("wallClockNow", () => {
  it("reads the provider's local clock into UTC fields", () => {
    // 00:30 UTC Oct 23 is 8:30 PM Oct 22 in New York.
    expect(wallClockNow(new Date("2026-10-23T00:30:00Z"), "America/New_York").toISOString()).toBe(
      "2026-10-22T20:30:00.000Z",
    );
  });
});

describe("get_job_detail", () => {
  it("leads with the matched job and lists the others", async () => {
    mockFindJobDetails.mockResolvedValue([
      job(),
      job({ id: "x2", scheduledAt: new Date(Date.UTC(2026, 8, 16, 13)), serviceName: "Pressure Washing" }),
    ]);
    const out = await handler({ customerName: "Bryce Tran", date: "2026-10-22" }, {});
    expect(mockFindJobDetails).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      customerName: "Bryce Tran",
      date: "2026-10-22",
    });
    expect(out).toMatch(/^Bryce Tran · Half-trailer haul off · Thu, Oct 22 9(:00)?\s?am/i);
    expect(out).toContain("Status: done · Price $700");
    expect(out).toContain("[job: 5a3e0000-0000-4000-8000-000000000004]");
    expect(out).toMatch(/Other jobs for Bryce Tran: Sep 16 Pressure Washing \(done\)/);
  });

  it("attaches the matched job as a record card", async () => {
    mockFindJobDetails.mockResolvedValue([job()]);
    const { ui } = normalizeToolHandlerResult(
      await rawHandler({ customerName: "Bryce Tran" }, {}),
    );
    expect(ui).toMatchObject({
      v: 1,
      kind: "record",
      entity: "job",
      id: "5a3e0000-0000-4000-8000-000000000004",
      title: "Half-trailer haul off",
      customerName: "Bryce Tran",
      amountCents: 70000,
      quickReply: { label: "What's next?", prompt: "What's next on Bryce Tran's job?" },
    });
  });

  it("says plainly when nothing matches the day", async () => {
    mockFindJobDetails.mockResolvedValue([]);
    expect(await handler({ customerName: "Bryce Tran", date: "2026-10-30" }, {})).toMatch(
      /No job for Bryce Tran on 2026-10-30/,
    );
  });
});

describe("buildJobRecordCard", () => {
  it("shows a paid job as done and paid in green", () => {
    const card = buildJobRecordCard(
      job({ invoice: { id: "i", number: "INV-1", status: "paid", totalCents: 70000, token: "t", sentAt: null, paidAt: null } }),
      WALL_NOW,
    );
    expect(card).toMatchObject({ status: "Done, paid", statusTone: "positive" });
    expect(card?.subtitle).toMatch(/^Today, 9:00 AM/);
  });

  it("shows an upcoming job as scheduled", () => {
    const card = buildJobRecordCard(
      job({ status: "accepted", scheduledAt: new Date(Date.UTC(2026, 9, 23, 14)) }),
      WALL_NOW,
    );
    expect(card).toMatchObject({ status: "Scheduled", statusTone: "neutral" });
    expect(card?.subtitle).toMatch(/^Tomorrow, 2:00 PM/);
  });
});

describe("refunds (VLG-0039, Nov 29: 'I can't see any refund')", () => {
  const refundedInvoice = (refundedCents: number) => ({
    id: "5a3e0000-0000-4000-8000-000000000009",
    number: "VLG-0039",
    status: "paid",
    totalCents: 100,
    token: "tok-39",
    sentAt: new Date("2026-11-29T13:00:00Z"),
    paidAt: new Date("2026-11-29T14:00:00Z"),
    tipCents: 0,
    refundedCents,
    refundedAt: new Date("2026-11-29T14:59:00Z"),
  });

  it("job detail says the invoice was refunded, with the amount and date", async () => {
    mockFindJobDetails.mockResolvedValue([job({ priceCents: 100, invoice: refundedInvoice(100) })]);
    const out = await handler({ customerName: "Bryce Tran" }, {});
    expect(out).toContain("Invoice: VLG-0039 paid $1, refunded in full ($1) on Nov 29");
    expect(out).toMatch(/Paid Oct|Paid Nov/);
    expect(out).toContain("then refunded in full ($1) on Nov 29");
    expect(out).toContain("the answer is yes");
  });

  it("a partial refund names what went back and what was kept", () => {
    const steps = jobNextSteps(job({ invoice: refundedInvoice(40) }), WALL_NOW, "America/New_York");
    expect(steps[0]).toContain("$0.40 refunded on Nov 29, $0.60 kept");
  });

  it("an unrefunded paid invoice reads as before", () => {
    const steps = jobNextSteps(job({ invoice: refundedInvoice(0) }), WALL_NOW);
    expect(steps[0]).toBe("Paid Nov 29. Nothing owed.");
  });

  it("the record card reads Refunded, not Done, paid", () => {
    expect(buildJobRecordCard(job({ invoice: refundedInvoice(100) }), WALL_NOW)).toMatchObject({
      status: "Refunded",
      statusTone: "neutral",
    });
    expect(buildJobRecordCard(job({ invoice: refundedInvoice(40) }), WALL_NOW)).toMatchObject({
      status: "Partly refunded",
    });
  });
});
