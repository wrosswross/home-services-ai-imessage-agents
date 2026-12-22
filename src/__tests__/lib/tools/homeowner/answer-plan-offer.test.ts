import { beforeEach, describe, expect, it, vi } from "vitest";

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

const m = vi.hoisted(() => ({
  ctx: vi.fn(),
  actor: vi.fn(),
  linked: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("@/lib/context", () => ({ requireCtx: m.ctx }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: m.actor },
    $queryRaw: m.linked,
    customerPlanOffer: { findFirst: m.findFirst, updateMany: m.updateMany },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { answerPlanOffer } from "@/lib/tools/homeowner/answer-plan-offer";

type Handler = { handler: (i: unknown, o: unknown) => Promise<string> };
const answer = (i: unknown) => (answerPlanOffer as unknown as Handler).handler(i, null);

const BUSINESS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OFFER = { id: "o1", signUpUrl: "https://village.example.com/p/k3x9", streetWeekday: 2, cardAvailable: true };

beforeEach(() => {
  vi.clearAllMocks();
  // The shared number: a customer's 1:1 thread belongs to the house tenant,
  // linked to the business that did the job.
  m.ctx.mockReturnValue({
    tenantId: VILLAGE_HOUSE_TENANT_ID,
    conversationId: "conv-1on1",
    mode: "homeowner_dm",
    actorId: "cust-1",
    role: "homeowner",
  });
  m.linked.mockResolvedValue([{ linked_provider_profile_id: BUSINESS }]);
  m.actor.mockResolvedValue({ phoneE164: "+14045550199" });
  m.findFirst.mockResolvedValue(OFFER);
  m.updateMany.mockResolvedValue({ count: 1 });
});

describe("answer_plan_offer", () => {
  it("on the shared number, finds the offer under the linked business, never the house tenant", async () => {
    const out = await answer({ answer: "yes" });
    const where = m.findFirst.mock.calls[0]![0].where;
    expect(where.tenantId).toBe(BUSINESS);
    expect(where.tenantId).not.toBe(VILLAGE_HOUSE_TENANT_ID);
    expect(where.customerPhone).toBe("+14045550199");
    // A repeat yes still finds its offer; only a no closes it.
    expect(where.OR).toEqual([{ answer: null }, { answer: "yes" }]);
    expect(out).toContain('"Great. You can confirm Tuesdays and save a card here: https://village.example.com/p/k3x9"');
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", answer: null },
      data: { answer: "yes", answeredAt: expect.any(Date) },
    });
  });

  it("with no linked business on the house tenant's thread, looks nowhere", async () => {
    m.linked.mockResolvedValue([{ linked_provider_profile_id: null }]);
    expect(await answer({ answer: "yes" })).toMatch(/no open plan offer/);
    expect(m.findFirst).not.toHaveBeenCalled();
  });

  it("in a customer group, the business is the conversation's tenant", async () => {
    m.ctx.mockReturnValue({ tenantId: BUSINESS, conversationId: "g", mode: "customer_group", actorId: "cust-1", role: "homeowner" });
    m.linked.mockResolvedValue([{ linked_provider_profile_id: null }]);
    await answer({ answer: "no" });
    expect(m.findFirst.mock.calls[0]![0].where.tenantId).toBe(BUSINESS);
    expect(m.updateMany.mock.calls[0]![0].data.answer).toBe("no");
  });

  it("records a no even after a yes, and a repeat yes leaves the first answer", async () => {
    await answer({ answer: "no" });
    expect(m.updateMany.mock.calls[0]![0]).toEqual({
      where: { id: "o1" },
      data: { answer: "no", answeredAt: expect.any(Date) },
    });
    await answer({ answer: "yes" });
    expect(m.updateMany.mock.calls[1]![0].where).toEqual({ id: "o1", answer: null });
  });

  it("without a card, the link starts the plan", async () => {
    m.findFirst.mockResolvedValue({ ...OFFER, cardAvailable: false, streetWeekday: null });
    expect(await answer({ answer: "yes" })).toContain(
      '"Great. You can confirm your first visit and start your plan here: https://village.example.com/p/k3x9"',
    );
  });

  it("only the customer answers", async () => {
    m.ctx.mockReturnValue({ tenantId: BUSINESS, conversationId: "g", mode: "customer_group", actorId: "owner", role: "provider" });
    expect(await answer({ answer: "yes" })).toMatch(/Only the customer/);
    expect(m.findFirst).not.toHaveBeenCalled();
  });
});
