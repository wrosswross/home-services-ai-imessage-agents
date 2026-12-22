import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCtx = vi.hoisted(() => vi.fn());
const mockActor = vi.hoisted(() => vi.fn());
const mockFind = vi.hoisted(() => vi.fn());
const mockFindClosed = vi.hoisted(() => vi.fn());
const mockAnswer = vi.hoisted(() => vi.fn());
const mockFile = vi.hoisted(() => vi.fn());
const mockResolve = vi.hoisted(() => vi.fn());
const mockEvent = vi.hoisted(() => vi.fn());
const mockLinked = vi.hoisted(() => vi.fn());
const mockLoadPending = vi.hoisted(() => vi.fn());
const mockCommitPending = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({ requireCtx: mockCtx }));
vi.mock("@/lib/prisma", () => ({
  prisma: { actor: { findUnique: mockActor }, $queryRaw: mockLinked },
}));
vi.mock("@/lib/renewals/renewal-rows", () => ({
  findOpenRenewalForPhone: mockFind,
  findRecentlyClosedRenewalForPhone: mockFindClosed,
}));
vi.mock("@/lib/renewals/village-renewals", () => ({ answerVillageRenewal: mockAnswer }));
vi.mock("@/lib/renewals/renewal-needs-you", () => ({
  fileRenewalNeedsYou: mockFile,
  resolveRenewalNeedsYou: mockResolve,
}));
vi.mock("@/lib/renewals/renewal-events", () => ({ recordRenewalEvent: mockEvent }));
vi.mock("@/lib/renewals/pending-offer", () => ({
  loadPendingOffer: mockLoadPending,
  commitPendingOffer: mockCommitPending,
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { answerPlanRenewal } from "@/lib/tools/homeowner/answer-plan-renewal";

type Handler = { handler: (i: unknown, o: unknown) => Promise<string> };
const answer = (i: unknown) => (answerPlanRenewal as unknown as Handler).handler(i, null);

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const row = {
  id: "r1",
  providerProfileId: TENANT,
  customerName: "Marcus Bell",
  planName: "Mowing every 2 weeks",
  seasonYear: 2027,
  firstVisitAt: new Date("2027-03-02T14:00:00Z"),
  timeZone: "America/New_York",
  oldPriceCents: 8500,
  newPriceCents: 8900,
};
const YES = {
  ok: true,
  answer: "yes",
  firstVisitAt: "2027-03-02T14:00:00.000Z",
  reauthorized: false,
  autopayTurnedOff: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx.mockReturnValue({
    tenantId: TENANT,
    conversationId: "conv-9",
    mode: "customer_group",
    actorId: "cust-1",
    role: "homeowner",
  });
  mockActor.mockResolvedValue({ phoneE164: "+14045550123" });
  mockFind.mockResolvedValue(row);
  mockFindClosed.mockResolvedValue(null);
  mockFile.mockResolvedValue({ ok: true, taskId: "t1", created: true });
  // A customer group: the conversation's tenant is the business, no link.
  mockLinked.mockResolvedValue([{ linked_provider_profile_id: null }]);
  mockLoadPending.mockResolvedValue(null);
});

const PENDING = {
  priceCents: 8000,
  change: null,
  respondBy: "2027-02-16T04:59:59.000Z",
  messageId: "m-offer",
  offerKey: "plan-renewal:r1:offer:msg-1:8000:same",
  texted: true,
};

describe("answer_plan_renewal", () => {
  it("finds the ask from the customer's own phone for this business", async () => {
    mockAnswer.mockResolvedValue(YES);
    await answer({ answer: "yes" });
    expect(mockFind).toHaveBeenCalledWith(TENANT, "+14045550123");
  });

  it("on the shared number's house-tenant 1:1 thread, finds the ask under the linked business", async () => {
    const HOUSE = (await import("@/lib/constants")).VILLAGE_HOUSE_TENANT_ID;
    mockCtx.mockReturnValue({
      tenantId: HOUSE,
      conversationId: "conv-1on1",
      mode: "homeowner_dm",
      actorId: "cust-1",
      role: "homeowner",
    });
    mockLinked.mockResolvedValue([{ linked_provider_profile_id: TENANT }]);
    mockAnswer.mockResolvedValue(YES);
    const out = await answer({ answer: "yes" });
    expect(mockFind).toHaveBeenCalledWith(TENANT, "+14045550123");
    expect(mockAnswer).toHaveBeenCalledWith(expect.objectContaining({ providerProfileId: TENANT, answer: "yes" }));
    expect(out).toMatch(/keeps their spot/);
  });

  it("never looks under the house tenant itself", async () => {
    const HOUSE = (await import("@/lib/constants")).VILLAGE_HOUSE_TENANT_ID;
    mockCtx.mockReturnValue({ tenantId: HOUSE, conversationId: "c", mode: "homeowner_dm", actorId: "cust-1", role: "homeowner" });
    expect(await answer({ answer: "yes" })).toMatch(/no open renewal/);
    expect(mockFind).not.toHaveBeenCalled();
  });

  it("a yes is the customer's, keeps the spot, closes any waiting item, and gives the board's reply", async () => {
    mockAnswer.mockResolvedValue(YES);
    const out = await answer({ answer: "yes" });
    expect(mockAnswer).toHaveBeenCalledWith({
      providerProfileId: TENANT,
      renewalId: "r1",
      answer: "yes",
      source: "customer",
    });
    expect(mockResolve).toHaveBeenCalledWith({ tenantId: TENANT, renewalId: "r1" });
    expect(mockEvent).toHaveBeenCalledWith(expect.objectContaining({ moment: "yes", conversationId: "conv-9" }));
    expect(out).toContain('"You\'re set for Tue, Mar 2. We\'ll text you the day before."');
  });

  it("a yes to an offer Village never saved saves the offer first, so it renews at the offered price", async () => {
    mockLoadPending.mockResolvedValue(PENDING);
    mockCommitPending.mockResolvedValue(true);
    mockAnswer.mockResolvedValue(YES);
    const out = await answer({ answer: "yes" });
    expect(mockLoadPending).toHaveBeenCalledWith(TENANT, "r1");
    expect(mockCommitPending).toHaveBeenCalledWith({ row, pending: PENDING });
    expect(mockCommitPending.mock.invocationCallOrder[0]!).toBeLessThan(mockAnswer.mock.invocationCallOrder[0]!);
    expect(out).toMatch(/keeps their spot/);
  });

  it("a yes to an offer that still won't save is refused and goes to the owner", async () => {
    mockLoadPending.mockResolvedValue(PENDING);
    mockCommitPending.mockResolvedValue(false);
    const out = await answer({ answer: "yes" });
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockFile).toHaveBeenCalledWith(
      expect.objectContaining({
        situation: "save_failed",
        detail: "Said yes to the offer of $80 a visit, but the offer never saved.",
      }),
    );
    expect(out).not.toMatch(/keeps their spot/);
  });

  it("a yes while the owner's offer is still being texted goes to the owner, never renews at the old price", async () => {
    mockLoadPending.mockResolvedValue({ ...PENDING, texted: false, messageId: null });
    const out = await answer({ answer: "yes" });
    expect(mockCommitPending).not.toHaveBeenCalled();
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(mockFile).toHaveBeenCalledWith(
      expect.objectContaining({
        situation: "save_failed",
        detail: "Said yes while your offer of $80 a visit was still being texted.",
      }),
    );
    expect(out).not.toMatch(/keeps their spot/);
  });

  it("tells the owner when autopay went off because the new terms couldn't be filled in", async () => {
    mockAnswer.mockResolvedValue({ ...YES, autopayTurnedOff: true });
    await answer({ answer: "yes" });
    expect(mockFile).toHaveBeenCalledWith(expect.objectContaining({ situation: "autopay_off" }));
  });

  it("every no goes to the owner with what they said; the plan stays open", async () => {
    mockAnswer.mockResolvedValue({ ok: true, answer: "no", cancelledVisits: 0, alreadyRecorded: false });
    const out = await answer({ answer: "no", noReason: "customer_moved", detail: "Selling the house in March" });
    expect(mockAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        answer: "no",
        source: "customer",
        reason: "customer_moved",
        note: "Selling the house in March",
      }),
    );
    expect(mockFile).toHaveBeenCalledWith(
      expect.objectContaining({
        situation: "no",
        detail: "Selling the house in March",
        noReason: "customer_moved",
        conversationId: "conv-9",
        customerActorId: "cust-1",
      }),
    );
    expect(mockEvent).toHaveBeenCalledWith(expect.objectContaining({ moment: "no" }));
    expect(out).toMatch(/Promise nothing/);
  });

  it("a price objection is a no with reason price, and waits on the owner", async () => {
    mockAnswer.mockResolvedValue({ ok: true, answer: "no", cancelledVisits: 0, alreadyRecorded: false });
    await answer({ answer: "price", detail: "Said the new price is too high." });
    expect(mockAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answer: "no", reason: "price", source: "customer" }),
    );
    expect(mockFile).toHaveBeenCalledWith(expect.objectContaining({ situation: "price", noReason: "price" }));
    expect(mockEvent).toHaveBeenCalledWith(expect.objectContaining({ moment: "no" }));
  });

  it("a change request waits on the owner in Needs You", async () => {
    mockAnswer.mockResolvedValue({ ok: true, answer: "change", alreadyRecorded: false });
    await answer({ answer: "change", detail: "Asked to go from weekly to every 2 weeks next season." });
    expect(mockFile).toHaveBeenCalledWith(expect.objectContaining({ situation: "change" }));
    expect(mockEvent).toHaveBeenCalledWith(expect.objectContaining({ moment: "change" }));
  });

  it("a yes after the plan stopped reaches the owner", async () => {
    mockFind.mockResolvedValue(null);
    mockFindClosed.mockResolvedValue(row);
    const out = await answer({ answer: "yes" });
    expect(mockFile).toHaveBeenCalledWith(expect.objectContaining({ situation: "late_yes" }));
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(out).toMatch(/already stopped/);
  });

  it("a yes Village refuses as past the deadline reaches the owner too", async () => {
    mockAnswer.mockResolvedValue({ ok: false, status: 409, error: "past_deadline" });
    await answer({ answer: "yes" });
    expect(mockFile).toHaveBeenCalledWith(expect.objectContaining({ situation: "late_yes" }));
  });

  it("an answer that didn't save reaches the owner", async () => {
    mockAnswer.mockResolvedValue({ ok: false, status: 502, error: "Village renewals API is unavailable" });
    const out = await answer({ answer: "no", detail: "No thanks" });
    expect(mockFile).toHaveBeenCalledWith(expect.objectContaining({ situation: "save_failed" }));
    expect(out).toMatch(/couldn't save/);
  });

  it("does nothing without an open ask, and never for the owner", async () => {
    mockFind.mockResolvedValue(null);
    expect(await answer({ answer: "yes" })).toMatch(/no open renewal/);
    mockCtx.mockReturnValue({ tenantId: TENANT, conversationId: "c", mode: "customer_group", actorId: "o", role: "provider" });
    expect(await answer({ answer: "yes" })).toMatch(/Only the customer/);
    expect(mockAnswer).not.toHaveBeenCalled();
  });
});
