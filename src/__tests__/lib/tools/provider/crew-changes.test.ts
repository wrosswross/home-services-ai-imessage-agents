import { beforeEach, describe, expect, it, vi } from "vitest";

const mockChange = vi.hoisted(() => vi.fn());
const mockSchedule = vi.hoisted(() => vi.fn());
const mockCtx = vi.hoisted(() => vi.fn());
const mockCheck = vi.hoisted(() => vi.fn());
const mockRecord = vi.hoisted(() => vi.fn());
const mockClear = vi.hoisted(() => vi.fn());

vi.mock("@/lib/crew/village-crew", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crew/village-crew")>(
    "@/lib/crew/village-crew",
  );
  return {
    ...actual,
    requestVillageCrewChange: mockChange,
    fetchVillageCrewSchedule: mockSchedule,
  };
});
vi.mock("@/lib/context", () => ({ requireCtx: mockCtx }));
vi.mock("@/lib/crew/pending-crew-change", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crew/pending-crew-change")>(
    "@/lib/crew/pending-crew-change",
  );
  return {
    ...actual,
    checkCrewChangeConfirm: mockCheck,
    recordCrewChangePreview: mockRecord,
    clearCrewChangePreview: mockClear,
  };
});

import { assignCrewToJob } from "@/lib/tools/provider/assign-crew-to-job";
import { getCrewSchedule } from "@/lib/tools/provider/get-crew-schedule";
import { markCrewPaid } from "@/lib/tools/provider/mark-crew-paid";

type Handler = { handler: (i: unknown, o: unknown) => Promise<string> };
const markPaid = (i: unknown) => (markCrewPaid as unknown as Handler).handler(i, null);
const assign = (i: unknown) => (assignCrewToJob as unknown as Handler).handler(i, null);
const schedule = (i: unknown) => (getCrewSchedule as unknown as Handler).handler(i, null);

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
    ...overrides,
  };
}

const CREW_SURFACES = [
  ctx({ mode: "team_group", role: "crew" }),
  ctx({ mode: "crew_dm", role: "crew" }),
  ctx({ mode: "customer_group", role: "homeowner" }),
  ctx({ mode: "provider_dm", role: "crew" }),
];

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx.mockReturnValue(ctx());
  mockCheck.mockResolvedValue({ ok: true });
});

describe("mark_crew_paid", () => {
  it("previews first and changes nothing", async () => {
    mockChange.mockResolvedValue({
      ok: true,
      stage: "preview",
      summary: "Mark $95.00 paid to Alex Rivera for 1 job by Venmo:\n- Oct 10 Pressure washing for Sam: $95.00",
      confirmCode: "a1b2c3d4e5",
    });
    const out = await markPaid({ memberName: "Alex", paymentMethod: "venmo" });
    expect(mockChange).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      stage: "preview",
      action: "mark_paid",
      memberName: "Alex",
      paymentMethod: "venmo",
    });
    expect(out).toContain("Preview (nothing changed yet):");
    expect(out).toContain("confirmCode: a1b2c3d4e5");
    expect(out).not.toMatch(/^OK:/);
    expect(mockRecord).toHaveBeenCalledWith({
      conversationId: "conv-1",
      action: "mark_paid",
      confirmCode: "a1b2c3d4e5",
    });
  });

  it("won't confirm in the same turn as the preview", async () => {
    mockCheck.mockResolvedValue({ ok: false, reason: "no_reply_yet" });
    const out = await markPaid({ memberName: "Alex", confirmed: true, confirmCode: "a1b2c3d4e5" });
    expect(out).toMatch(/^FAILED: The owner hasn't answered the preview yet/);
    expect(mockCheck).toHaveBeenCalledWith({
      conversationId: "conv-1",
      ownerActorId: "actor-1",
      action: "mark_paid",
      confirmCode: "a1b2c3d4e5",
    });
    expect(mockChange).not.toHaveBeenCalled();
  });

  it("refuses confirmed=true without the preview's code", async () => {
    const out = await markPaid({ memberName: "Alex", confirmed: true });
    expect(out).toMatch(/^FAILED:/);
    expect(mockChange).not.toHaveBeenCalled();
  });

  it("applies with the code and reports OK", async () => {
    mockChange.mockResolvedValue({
      ok: true,
      stage: "applied",
      summary: "Marked $95.00 paid to Alex Rivera for 1 job by Venmo.",
    });
    const out = await markPaid({
      memberName: "Alex",
      paymentMethod: "venmo",
      confirmed: true,
      confirmCode: " a1b2c3d4e5 ",
    });
    expect(mockChange).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: "tenant-A",
        stage: "apply",
        confirmCode: "a1b2c3d4e5",
      }),
    );
    expect(out).toBe("OK: Marked $95.00 paid to Alex Rivera for 1 job by Venmo.");
    expect(mockClear).toHaveBeenCalledWith("conv-1");
  });

  it("passes Village's choices back when a name is ambiguous", async () => {
    mockChange.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'More than one crew member matches "Sam". Which one?',
      choices: ["Sam Lee", "Sam Ortiz"],
    });
    const out = await markPaid({ memberName: "Sam" });
    expect(out).toBe(
      'FAILED: More than one crew member matches "Sam". Which one? Options: Sam Lee; Sam Ortiz.',
    );
  });

  it("is owner-only", async () => {
    for (const c of CREW_SURFACES) {
      mockCtx.mockReturnValue(c);
      expect(await markPaid({ memberName: "Alex" })).toMatch(/^FAILED:/);
    }
    expect(mockChange).not.toHaveBeenCalled();
  });
});

describe("assign_crew_to_job", () => {
  it("needs a job to work on", async () => {
    const out = await assign({ action: "assign", memberName: "Alex" });
    expect(out).toBe("Which job? Give me the customer name and the day.");
    expect(mockChange).not.toHaveBeenCalled();
  });

  it("previews an assignment by customer and day", async () => {
    mockChange.mockResolvedValue({
      ok: true,
      stage: "preview",
      summary: "Put Alex Rivera on Pressure washing for Sam Lee, Sun, Oct 25 at 9am ET.",
      confirmCode: "ffeeddccbb",
    });
    const out = await assign({
      action: "assign",
      memberName: "Alex",
      customerName: "Sam",
      date: "2026-10-25",
    });
    expect(mockChange).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      stage: "preview",
      action: "assign",
      memberName: "Alex",
      customerName: "Sam",
      date: "2026-10-25",
    });
    expect(out).toContain("confirmCode: ffeeddccbb");
    expect(mockRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: "assign", confirmCode: "ffeeddccbb" }),
    );
  });

  it("won't apply a crew change for a code from a different preview", async () => {
    mockCheck.mockResolvedValue({ ok: false, reason: "different_preview" });
    const out = await assign({
      action: "unassign",
      memberName: "Alex",
      customerName: "Sam",
      confirmed: true,
      confirmCode: "zzzz",
    });
    expect(out).toMatch(/^FAILED: That confirmCode isn't from the latest preview/);
    expect(mockChange).not.toHaveBeenCalled();
  });

  it("is owner-only", async () => {
    for (const c of CREW_SURFACES) {
      mockCtx.mockReturnValue(c);
      expect(
        await assign({ action: "unassign", memberName: "Alex", customerName: "Sam" }),
      ).toMatch(/^FAILED:/);
    }
    expect(mockChange).not.toHaveBeenCalled();
  });
});

describe("get_crew_schedule", () => {
  it("relays Village's schedule for this tenant", async () => {
    mockSchedule.mockResolvedValue({
      ok: true,
      text: "Sun, Oct 25 at 9am ET: Pressure washing for Sam Lee. Crew: Alex Rivera (confirmed)",
      jobCount: 1,
      unstaffedCount: 0,
    });
    const out = await schedule({ days: 14 });
    expect(mockSchedule).toHaveBeenCalledWith({ providerProfileId: "tenant-A", days: 14 });
    expect(out).toContain("Crew: Alex Rivera (confirmed)");
  });

  it("is owner-only", async () => {
    for (const c of CREW_SURFACES) {
      mockCtx.mockReturnValue(c);
      expect(await schedule({ days: 14 })).toMatch(/^FAILED:/);
    }
    expect(mockSchedule).not.toHaveBeenCalled();
  });
});
