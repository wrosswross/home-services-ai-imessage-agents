import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetchPay = vi.hoisted(() => vi.fn());
const mockCtx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/crew/village-crew", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crew/village-crew")>(
    "@/lib/crew/village-crew",
  );
  return { ...actual, fetchVillageCrewPay: mockFetchPay };
});
vi.mock("@/lib/context", () => ({ requireCtx: mockCtx }));

import { getCrewPayroll } from "@/lib/tools/provider/get-crew-payroll";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (
  getCrewPayroll as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;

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

// The exact text Village returns for a tenant with owed, waiting, and skipped
// jobs (see village src/lib/crew/payroll-report.ts formatCrewPayReportText).
const VILLAGE_TEXT = [
  "You owe your crew $95.00.",
  "$80.00 more needs you to approve the hours before it counts as owed.",
  "",
  "Alex Rivera: $95.00 owed, $80.00 needs your OK",
  "- Oct 10 Pressure washing for Sam: $95.00, owed",
  "- Oct 18 Pressure washing for Kim: $80.00, needs your OK",
].join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx.mockReturnValue(ctx());
});

describe("get_crew_payroll", () => {
  it("asks Village for this tenant's outstanding pay and relays its text", async () => {
    mockFetchPay.mockResolvedValue({
      ok: true,
      text: VILLAGE_TEXT,
      totals: { owedCents: 9500, paidCents: 0, waitingCents: 8000 },
      notCountedCents: 0,
      members: [{ name: "Alex Rivera", owedCents: 9500, paidCents: 0, waitingCents: 8000 }],
    });

    const normalized = normalizeToolHandlerResult(await handler({ window: "outstanding" }, null));
    expect(mockFetchPay).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      window: "outstanding",
    });
    expect(normalized.text).toBe(VILLAGE_TEXT);
    expect(normalized.ui).toMatchObject({ kind: "chart" });
  });

  it("maps the legacy all_outstanding window and passes a member filter", async () => {
    mockFetchPay.mockResolvedValue({
      ok: true,
      text: "You don't owe Alex Rivera anything right now.",
      totals: { owedCents: 0, paidCents: 0, waitingCents: 0 },
      notCountedCents: 0,
      members: [],
    });
    const result = await handler({ window: "all_outstanding", memberName: " Alex " }, null);
    expect(mockFetchPay).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      window: "outstanding",
      memberName: "Alex",
    });
    expect(result).toBe("You don't owe Alex Rivera anything right now.");
  });

  it("never returns pay to a crew member, even if mis-composed", async () => {
    for (const c of [
      ctx({ mode: "team_group", role: "crew" }),
      ctx({ mode: "crew_dm", role: "crew" }),
      ctx({ mode: "customer_group", role: "homeowner" }),
      ctx({ mode: "provider_dm", role: "crew" }),
    ]) {
      mockCtx.mockReturnValue(c);
      const result = await handler({ window: "outstanding" }, null);
      expect(String(result)).toMatch(/^FAILED:/);
    }
    expect(mockFetchPay).not.toHaveBeenCalled();
  });

  it("says where to look when Village can't be reached", async () => {
    mockFetchPay.mockResolvedValue({ ok: false, status: 502, error: "down" });
    const result = await handler({ window: "outstanding" }, null);
    expect(result).toBe(
      "FAILED: I couldn't reach payroll just now. The numbers are in Crew > Payroll in the Village app.",
    );
  });
});
