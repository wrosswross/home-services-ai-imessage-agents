import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  handler: null as null | ((ctx: unknown) => Promise<unknown>),
  find: vi.fn(),
  resolve: vi.fn(),
  record: vi.fn(),
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn((_cfg: unknown, _trigger: unknown, fn: (ctx: unknown) => Promise<unknown>) => {
      m.handler = fn;
      return {};
    }),
  },
}));
vi.mock("@/lib/renewals/renewal-rows", () => ({
  findRenewalForTenant: m.find,
}));
vi.mock("@/lib/renewals/renewal-needs-you", () => ({
  closeRenewalNeedsYouAtDeadline: m.resolve,
}));
vi.mock("@/lib/renewals/renewal-events", () => ({
  recordRenewalEvent: m.record,
}));

import { stoppedSummary } from "@/inngest/functions/plan-renewals-stopped";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const step = { run: (_id: string, fn: () => Promise<unknown>) => fn() };
const run = (data: unknown) => m.handler!({ event: { data }, step });
const row = (id: string, customerName: string) => ({
  id,
  providerProfileId: TENANT,
  customerName,
  planName: "Mowing",
  customerPhone: "+14045550123",
});

beforeEach(() => {
  m.find.mockReset();
  m.resolve.mockReset().mockResolvedValue({ closed: 1, offerNotSaved: false });
  m.record.mockReset().mockResolvedValue(undefined);
  m.find.mockImplementation(async (_t: string, id: string) =>
    id === "r1" ? row("r1", "Lena Marsh") : id === "r2" ? row("r2", "Paul Becker") : row("r3", "Rob Ames"),
  );
});

describe("plan-renewals-stopped", () => {
  it("closes each stopped plan's open Needs You items and writes why it stopped", async () => {
    await run({
      providerProfileId: TENANT,
      renewalIds: ["r1", "r2", "r3"],
      stops: [
        { renewalId: "r1", why: "said_no" },
        { renewalId: "r2", why: "held_back" },
        { renewalId: "r3", why: "no_answer" },
      ],
    });
    expect(m.resolve.mock.calls.map((c) => c[0].id)).toEqual(["r1", "r2", "r3"]);
    expect(m.record.mock.calls.map((c) => [c[0].renewalId, c[0].moment, c[0].summary])).toEqual([
      ["r1", "stopped", "Lena Marsh's Mowing ended at the renewal deadline: they said no and it wasn't settled"],
      ["r2", "stopped", "Paul Becker's Mowing ended at the renewal deadline: it was left out of the renewal texts"],
      ["r3", "stopped", "Rob Ames's Mowing ended at the renewal deadline: no answer"],
    ]);
  });

  it("an event from an older Village build (no reasons) reads as no answer", async () => {
    await run({ providerProfileId: TENANT, renewalIds: ["r3"] });
    expect(m.resolve).toHaveBeenCalledWith(expect.objectContaining({ id: "r3" }));
    expect(m.record.mock.calls[0]![0].summary).toBe(stoppedSummary(row("r3", "Rob Ames"), "no_answer"));
  });

  it("skips a renewal it can't find for this business", async () => {
    m.find.mockResolvedValue(null);
    expect(await run({ providerProfileId: TENANT, renewalIds: ["r9"] })).toEqual({ recorded: 0 });
    expect(m.resolve).not.toHaveBeenCalled();
  });

  it("every history line says the plan ended", () => {
    for (const why of ["no_answer", "said_no", "held_back"] as const) {
      expect(stoppedSummary(row("r1", "Lena Marsh"), why)).toMatch(
        /^Lena Marsh's Mowing ended at the renewal deadline: /,
      );
    }
  });

  it("history lines have no dashes", () => {
    for (const why of ["no_answer", "said_no", "held_back"] as const) {
      expect(stoppedSummary(row("r1", "Lena Marsh"), why)).not.toMatch(/[–—]/);
    }
  });
});
