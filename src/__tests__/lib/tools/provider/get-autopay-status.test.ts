import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ cards: vi.fn(), pastDue: vi.fn() }));
vi.mock("@/lib/provider/autopay-data", () => ({
  listCardsOnFile: m.cards,
  listPastDuePlans: m.pastDue,
}));
const gate = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/provider/autopay-plan", () => ({ providerHasAutopay: async () => gate.on }));
vi.mock("@/lib/context", () => ({ requireCtx: vi.fn(() => ({ tenantId: "tenant-A" })) }));

import { getAutopayStatus } from "@/lib/tools/provider/get-autopay-status";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (getAutopayStatus as { handler: (i: unknown, o: unknown) => Promise<unknown> })
  .handler;
const text = async (input: unknown) => normalizeToolHandlerResult(await handler(input, {})).text;

describe("get_autopay_status", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists who has a card on file, brand and last 4 only", async () => {
    m.cards.mockResolvedValue([
      { customerName: "Dana Fox", brand: "visa", last4: "4242", expMonth: 4, expYear: 2029, status: "active" },
      { customerName: "Lee Park", brand: "amex", last4: "0005", expMonth: 1, expYear: 2026, status: "expired" },
    ]);
    const out = await text({ view: "cards_on_file" });
    expect(m.cards).toHaveBeenCalledWith("tenant-A");
    expect(out).toContain("Dana Fox: Visa ending in 4242, expires 4/29");
    expect(out).toContain("Lee Park: Amex ending in 0005, expired");
  });

  it("lists past due plans with what's unpaid", async () => {
    m.pastDue.mockResolvedValue([
      { planName: "Weekly mowing", customerName: "Dana Fox", failedInvoices: 1, owedCents: 4500 },
    ]);
    expect(await text({ view: "past_due_plans" })).toContain(
      "Dana Fox, Weekly mowing: $45.00 unpaid",
    );
    m.pastDue.mockResolvedValue([]);
    expect(await text({ view: "past_due_plans" })).toContain("No plans are past due.");
  });

  it("answers honestly when autopay isn't on for the business", async () => {
    gate.on = false;
    expect(await text({ view: "cards_on_file" })).toContain("aren't turned on");
    expect(m.cards).not.toHaveBeenCalled();
    gate.on = true;
  });
});
