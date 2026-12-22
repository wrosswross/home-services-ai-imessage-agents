import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCtx = vi.hoisted(() => vi.fn());
const mockPreview = vi.hoisted(() => vi.fn());
const mockStart = vi.hoisted(() => vi.fn());
const mockAnswer = vi.hoisted(() => vi.fn());
const mockOffer = vi.hoisted(() => vi.fn());
const mockCheck = vi.hoisted(() => vi.fn());
const mockRecord = vi.hoisted(() => vi.fn());
const mockClear = vi.hoisted(() => vi.fn());
const mockHolds = vi.hoisted(() => vi.fn());
const mockFindByName = vi.hoisted(() => vi.fn());
const mockDeliver = vi.hoisted(() => vi.fn());
const mockResolveTask = vi.hoisted(() => vi.fn());
const mockMarkSent = vi.hoisted(() => vi.fn());
const mockEvent = vi.hoisted(() => vi.fn());
const mockLatestMessage = vi.hoisted(() => vi.fn());
// Open Needs You items, so the unsaved offer kept on one is real state.
const tasks = vi.hoisted(() => [] as { id: string; status: string; metadata: Record<string, unknown> }[]);
const mockCreateTask = vi.hoisted(() => vi.fn());
const updateFails = vi.hoisted(() => ({ on: false }));

vi.mock("@/lib/context", () => ({ requireCtx: mockCtx }));
vi.mock("@/lib/renewals/village-renewals", () => ({
  previewVillageRenewals: mockPreview,
  startVillageRenewals: mockStart,
  answerVillageRenewal: mockAnswer,
  offerVillageRenewalPrice: mockOffer,
}));
vi.mock("@/lib/renewals/pending-renewal-start", async () => {
  const actual = await vi.importActual<typeof import("@/lib/renewals/pending-renewal-start")>(
    "@/lib/renewals/pending-renewal-start",
  );
  return {
    ...actual,
    checkRenewalConfirm: mockCheck,
    recordRenewalPreview: mockRecord,
    clearRenewalPreview: mockClear,
  };
});
vi.mock("@/lib/renewals/plan-holds", () => ({ resolvePlanHolds: mockHolds }));
vi.mock("@/lib/renewals/renewal-rows", async () => {
  const actual = await vi.importActual<typeof import("@/lib/renewals/renewal-rows")>(
    "@/lib/renewals/renewal-rows",
  );
  return { ...actual, findOpenRenewalsByCustomerName: mockFindByName };
});
vi.mock("@/lib/renewals/renewal-needs-you", async () => {
  const actual = await vi.importActual<typeof import("@/lib/renewals/renewal-needs-you")>(
    "@/lib/renewals/renewal-needs-you",
  );
  return { ...actual, resolveRenewalNeedsYou: mockResolveTask };
});
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: mockDeliver }));
vi.mock("@/lib/provider/public-write", () => ({ markRenewalTextSent: mockMarkSent }));
vi.mock("@/lib/renewals/renewal-events", () => ({
  recordRenewalEvent: mockEvent,
  findCustomerConversation: async () => ({ conversationId: "cust-conv", customerActorId: "cust-1" }),
}));
vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: mockCreateTask,
  resolveInboxTask: async ({ taskId }: { taskId: string }) => {
    tasks.find((t) => t.id === taskId)!.status = "resolved";
  },
}));
vi.mock("@/lib/prisma", () => {
  const open = (where: { metadata?: { equals?: string } }) =>
    tasks.filter(
      (t) => t.status === "open" && (!where.metadata?.equals || t.metadata.renewalId === where.metadata.equals),
    );
  return {
    prisma: {
      message: { findFirst: mockLatestMessage },
      inboxTask: {
        findMany: async ({ where }: { where: { metadata?: { equals?: string } } }) =>
          open(where).map((t) => ({ ...t, referencedConversationId: "cust-conv", subjectActorId: "cust-1" })),
        update: async ({ where, data }: { where: { id: string }; data: { metadata: Record<string, unknown> } }) => {
          if (updateFails.on) throw new Error("db down");
          const t = tasks.find((x) => x.id === where.id)!;
          t.metadata = data.metadata;
          return t;
        },
      },
    },
  };
});
vi.mock("@/lib/scheduling/timezone", () => ({ getProviderTimezone: async () => "America/New_York" }));

import { planRenewals } from "@/lib/tools/provider/renewals/plan-renewals";
import { settlePlanRenewal } from "@/lib/tools/provider/renewals/settle-plan-renewal";

type Handler = { handler: (i: unknown, o: unknown) => Promise<unknown> };
const plan = (i: unknown) => (planRenewals as unknown as Handler).handler(i, null);
const settle = (i: unknown) => (settlePlanRenewal as unknown as Handler).handler(i, null) as Promise<string>;

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAUL = "1f0e8c1e-2b7a-4c7e-9a1b-111111111111";

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT,
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "app",
    actorId: "owner-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
    ...overrides,
  };
}

const PREVIEW = {
  ok: true,
  seasonYear: 2027,
  priceMode: "raise",
  raisePercent: 5,
  planCount: 29,
  totalCents: 3_593_000,
  code: "c0de1234",
  groups: [
    { key: "k1", title: "Every 2 weeks", count: 12, oldPriceCents: 8500, newPriceCents: 8900 },
    { key: "k2", title: "Weekly", count: 5, oldPriceCents: 6500, newPriceCents: 6800 },
    { key: "k3", title: "Lawn program", count: 12, oldPriceCents: 5900, newPriceCents: 6200 },
  ],
  heldBack: [
    { agreementId: "a1", customerName: "Dana Whitfield", reason: "owes_money", owedCents: 17000 },
    { agreementId: "a2", customerName: "Greg Lawson", reason: "owes_money", owedCents: 13000 },
    { agreementId: PAUL, customerName: "Paul Becker", reason: "selling", owedCents: 0 },
  ],
  reminderLabel: "Feb 8",
  respondByLabel: "Feb 15",
  sampleText: "Hi Marcus, it's Ridgeline Lawn & Wash. ...",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx.mockReturnValue(ctx());
  mockCheck.mockResolvedValue({ ok: true });
  mockHolds.mockResolvedValue({ holds: [{ agreementId: PAUL, reason: "selling" }], unmatched: [] });
  mockPreview.mockResolvedValue(PREVIEW);
  mockDeliver.mockResolvedValue({ ok: true, channel: "sms", messageId: "m1" });
  mockMarkSent.mockResolvedValue(true);
  mockLatestMessage.mockResolvedValue({ id: "msg-1" });
  tasks.length = 0;
  updateFails.on = false;
  // The renewal's Needs You item (her no) is open until the owner decides.
  tasks.push({ id: "task-1", status: "open", metadata: { trigger: "plan_renewal", renewalId: "r9", situation: "no" } });
  mockCreateTask.mockImplementation(async (input: { metadata: Record<string, unknown> }) => {
    const t = tasks.find((x) => x.status === "open" && x.metadata.renewalId === input.metadata.renewalId);
    if (t) t.metadata = input.metadata;
    else tasks.push({ id: `task-${tasks.length + 1}`, status: "open", metadata: input.metadata });
    return { ok: true, taskId: t?.id ?? "new", created: !t };
  });
  mockResolveTask.mockImplementation(async ({ renewalId }: { renewalId: string }) => {
    for (const t of tasks) if (t.metadata.renewalId === renewalId) t.status = "resolved";
    return 1;
  });
});

describe("plan_renewals", () => {
  it("shows the board's card from one sentence and sends nothing", async () => {
    const out = (await plan({
      priceMode: "raise",
      raisePercent: 5,
      leaveOut: [{ customerName: "Paul", reason: "selling" }],
    })) as { text: string; ui: Record<string, unknown> };
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockPreview).toHaveBeenCalledWith(TENANT, {
      priceMode: "raise",
      raisePercent: 5,
      holds: [{ agreementId: PAUL, reason: "selling" }],
    });
    expect(mockRecord).toHaveBeenCalledWith({ conversationId: "conv-1", code: "c0de1234" });
    expect(out.ui).toMatchObject({
      v: 1,
      kind: "renewal",
      title: "2027 renewals",
      planCount: 29,
      totalCents: 3_593_000,
      note: "I left out Dana and Greg, who owe money, and Paul, who's selling. Want me to send the texts?",
      review: { priceMode: "raise", raisePercent: 5, holds: [{ agreementId: PAUL, reason: "selling" }] },
      quickReply: { label: "Change prices" },
    });
    expect(out.text).toContain("code: c0de1234");
  });

  it("sends on the owner's yes with the review's code", async () => {
    mockStart.mockResolvedValue({ ok: true, asked: 29, heldBack: 3, tooLate: 0, noticeAt: null, queued: true });
    const out = (await plan({ priceMode: "raise", raisePercent: 5, confirmed: true, code: "c0de1234" })) as string;
    expect(mockCheck).toHaveBeenCalledWith({ conversationId: "conv-1", ownerActorId: "owner-1", code: "c0de1234" });
    expect(mockStart).toHaveBeenCalledWith(TENANT, expect.objectContaining({ priceMode: "raise" }), "c0de1234");
    expect(out).toMatch(/^OK: Renewal asks recorded for 29/);
    expect(mockClear).toHaveBeenCalledWith("conv-1");
  });

  it("won't send before the owner answers the review", async () => {
    mockCheck.mockResolvedValue({ ok: false, reason: "no_reply_yet" });
    const out = (await plan({ priceMode: "keep", confirmed: true, code: "c0de1234" })) as string;
    expect(out).toMatch(/^FAILED:/);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("asks for a fresh review when the plans changed", async () => {
    mockStart.mockResolvedValue({ ok: false, status: 409, error: "proposal_changed" });
    const out = (await plan({ priceMode: "keep", confirmed: true, code: "c0de1234" })) as string;
    expect(out).toContain("confirmed=false");
  });

  it("is the owner's only", async () => {
    mockCtx.mockReturnValue(ctx({ mode: "customer_group", role: "homeowner" }));
    expect(await plan({ priceMode: "keep" })).toMatch(/^FAILED:/);
    expect(mockPreview).not.toHaveBeenCalled();
  });
});

const lena = {
  id: "r9",
  providerProfileId: TENANT,
  agreementId: "sa9",
  seasonYear: 2027,
  oldPriceCents: 8500,
  newPriceCents: 8900,
  noticeAt: new Date(),
  noticeSentAt: new Date(),
  remindAt: null,
  reminderSentAt: null,
  respondBy: new Date("2027-02-16T04:59:59Z"),
  effectiveFrom: new Date("2026-12-01T05:00:00Z"),
  firstVisitAt: new Date("2027-03-02T14:00:00Z"),
  response: "no",
  closedAt: null,
  agreementStatus: "active",
  customerId: "c9",
  customerName: "Lena Marsh",
  customerPhone: "+14045550199",
  planName: "Mowing every 2 weeks",
  serviceName: "Mowing",
  businessName: "Ridgeline Lawn & Wash",
  timeZone: "America/New_York",
};

describe("settle_plan_renewal", () => {
  beforeEach(() => mockFindByName.mockResolvedValue([lena]));

  it("Offer $85: reopens the ask at that price, texts her, keeps the ask's id, closes the Needs You item", async () => {
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: "2027-03-02T14:00:00.000Z" });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockOffer).toHaveBeenCalledWith({
      providerProfileId: TENANT,
      renewalId: "r9",
      priceCents: 8500,
      change: null,
      // The deadline the text named (Feb 15 is more than a week out here).
      respondBy: lena.respondBy,
    });
    // Text first, then reopen.
    expect(mockDeliver.mock.invocationCallOrder[0]!).toBeLessThan(mockOffer.mock.invocationCallOrder[0]!);
    // Keyed to the owner's message this turn, not the clock.
    expect(mockDeliver.mock.calls[0]![0].idempotencyKey).toBe("plan-renewal:r9:offer:msg-1:8500:same");
    expect(mockDeliver.mock.calls[0]![0]).toMatchObject({
      tenantId: TENANT,
      phoneE164: "+14045550199",
      body: "Hi Lena, it's Ridgeline Lawn & Wash. We can keep your mowing every 2 weeks at $85 a visit, starting Tue, Mar 2. Would you like us to keep your spot? Just let us know by Feb 15.",
      messageType: "planRenewals",
    });
    expect(mockMarkSent).toHaveBeenCalledWith(expect.objectContaining({ which: "offer", messageId: "m1" }));
    expect(mockResolveTask).toHaveBeenCalledWith(expect.objectContaining({ renewalId: "r9" }));
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(out).toMatch(/^OK:.*Their yes renews it/);
  });

  it("a failed offer text changes nothing and keeps the Needs You item open", async () => {
    mockDeliver.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockOffer).not.toHaveBeenCalled();
    expect(mockResolveTask).not.toHaveBeenCalled();
    expect(out).toMatch(/^FAILED:.*nothing changed/);
  });

  it("an offer Village couldn't save after the text went keeps the item open, after retrying", async () => {
    mockOffer.mockResolvedValue({ ok: false, status: 502, error: "down" });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockOffer).toHaveBeenCalledTimes(3);
    expect(mockResolveTask).not.toHaveBeenCalled();
    expect(mockMarkSent).not.toHaveBeenCalled();
    expect(out).toMatch(/^FAILED:.*Try the same offer again.*won't get a second text/);
    // The offer she has waits on the open item, so her yes can't renew at $89.
    expect(tasks[0]).toMatchObject({
      status: "open",
      metadata: {
        renewalId: "r9",
        situation: "offer_unsaved",
        pendingOffer: {
          priceCents: 8500,
          change: null,
          respondBy: lena.respondBy.toISOString(),
          messageId: "m1",
          offerKey: "plan-renewal:r9:offer:msg-1:8500:same",
          texted: true,
        },
      },
    });
    expect(mockCreateTask.mock.calls[0]![0]).toMatchObject({
      title: "Offer not saved: Lena Marsh",
      preview: "Texted an offer at $85 a visit, but it didn't save. Try the offer again; they won't get a second text.",
    });
  });

  it("trying the same unsaved offer again saves it without a second text", async () => {
    mockOffer.mockResolvedValueOnce({ ok: false, status: 502, error: "down" });
    mockOffer.mockResolvedValueOnce({ ok: false, status: 502, error: "down" });
    mockOffer.mockResolvedValueOnce({ ok: false, status: 502, error: "down" });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    // A later turn, so a fresh text would have had a new key.
    mockLatestMessage.mockResolvedValue({ id: "msg-2" });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockDeliver).toHaveBeenCalledTimes(1);
    expect(mockOffer).toHaveBeenLastCalledWith({
      providerProfileId: TENANT,
      renewalId: "r9",
      priceCents: 8500,
      change: null,
      respondBy: lena.respondBy,
    });
    expect(mockMarkSent).toHaveBeenCalledWith(expect.objectContaining({ which: "offer", messageId: "m1" }));
    expect(tasks.every((t) => t.status === "resolved")).toBe(true);
    expect(out).toMatch(/^OK:.*No second text/);
  });

  it("a different offer after an unsaved one is a new text, and replaces it", async () => {
    mockOffer.mockResolvedValue({ ok: false, status: 502, error: "down" });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    mockLatestMessage.mockResolvedValue({ id: "msg-2" });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 80 });
    expect(mockDeliver).toHaveBeenCalledTimes(2);
    expect(mockDeliver.mock.calls[1]![0].idempotencyKey).toBe("plan-renewal:r9:offer:msg-2:8000:same");
    expect(tasks[0]!.metadata.pendingOffer).toMatchObject({ priceCents: 8000, messageId: "m1" });
  });

  it("a re-run of the same turn reuses the text's key; a new turn's offer is a new text", async () => {
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    mockLatestMessage.mockResolvedValue({ id: "msg-2" });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    const keys = mockDeliver.mock.calls.map((c) => c[0].idempotencyKey);
    expect(keys).toEqual([
      "plan-renewal:r9:offer:msg-1:8500:same",
      "plan-renewal:r9:offer:msg-1:8500:same",
      "plan-renewal:r9:offer:msg-2:8500:same",
    ]);
  });

  it("writes the offer to Needs You before the text, so a yes in the window renews at the offered price", async () => {
    const pendingNow = () => tasks.find((t) => t.status === "open")?.metadata.pendingOffer as Record<string, unknown>;
    mockDeliver.mockImplementation(async () => {
      // Already on the item, not yet marked texted, when the text goes.
      expect(pendingNow()).toMatchObject({ priceCents: 8500, texted: false, messageId: null });
      return { ok: true, channel: "sms", messageId: "m1" };
    });
    mockOffer.mockImplementation(async () => {
      // Between the text and Village's save: a yes now finds the texted
      // offer and saves it before renewing (answer_plan_renewal).
      expect(pendingNow()).toMatchObject({ priceCents: 8500, texted: true, messageId: "m1" });
      return { ok: true, respondBy: null, firstVisitAt: null };
    });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockOffer).toHaveBeenCalledTimes(1);
    // Cleared and closed once Village has it.
    expect(tasks.every((t) => t.status === "resolved" && !("pendingOffer" in t.metadata))).toBe(true);
    expect(out).toMatch(/^OK:/);
  });

  it("no text and nothing changed when the offer can't be written to Needs You first", async () => {
    updateFails.on = true;
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockOffer).not.toHaveBeenCalled();
    expect(out).toMatch(/^FAILED:.*no text was sent/);
  });

  it("with no open item, files one for the offer and closes it if the text doesn't go", async () => {
    tasks.length = 0;
    mockDeliver.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.status).toBe("resolved");
    expect(tasks[0]!.metadata).not.toHaveProperty("pendingOffer");
    expect(mockOffer).not.toHaveBeenCalled();
    expect(out).toMatch(/^FAILED:.*nothing changed/);
  });

  it("a text that doesn't go forgets the staged offer but keeps the owner's item open", async () => {
    mockDeliver.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(tasks[0]).toMatchObject({ status: "open", metadata: { situation: "no" } });
    expect(tasks[0]!.metadata).not.toHaveProperty("pendingOffer");
  });

  it("a new offer whose text doesn't go puts back the earlier offer the customer already has", async () => {
    const earlier = {
      priceCents: 8000,
      change: null,
      respondBy: "2027-02-16T04:59:59.000Z",
      messageId: "m0",
      offerKey: "plan-renewal:r9:offer:msg-0:8000:same",
      texted: true,
    };
    tasks[0]!.metadata.pendingOffer = earlier;
    mockDeliver.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(tasks[0]!.metadata.pendingOffer).toEqual(earlier);
  });

  it("when their yes already saved the offer, a failed save afterwards isn't an error", async () => {
    mockOffer.mockImplementation(async () => {
      // The customer's yes saved the offer and closed the item meanwhile.
      for (const t of tasks) {
        delete t.metadata.pendingOffer;
        t.status = "resolved";
      }
      return { ok: false, status: 409, error: "already_answered" };
    });
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    expect(mockCreateTask).not.toHaveBeenCalled();
    expect(out).toMatch(/^OK:.*their yes already saved it/);
  });

  it("resumes an offer staged but never known to be texted, with its own key and deadline", async () => {
    const staged = {
      priceCents: 8500,
      change: null,
      respondBy: "2027-02-20T04:59:59.000Z",
      messageId: null,
      offerKey: "plan-renewal:r9:offer:msg-0:8500:same",
      texted: false,
    };
    tasks[0]!.metadata.pendingOffer = staged;
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    // The gateway dedupes on the key, so a text that did go isn't sent twice.
    expect(mockDeliver.mock.calls[0]![0].idempotencyKey).toBe(staged.offerKey);
    expect(mockDeliver.mock.calls[0]![0].body).toContain("by Feb 19");
    expect(mockOffer).toHaveBeenCalledWith(expect.objectContaining({ respondBy: new Date(staged.respondBy) }));
  });

  it("without a turn to key on, every offer gets a key of its own", async () => {
    mockLatestMessage.mockResolvedValue(null);
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    tasks.push({ id: "task-9", status: "open", metadata: { trigger: "plan_renewal", renewalId: "r9", situation: "no" } });
    await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 });
    const keys = mockDeliver.mock.calls.map((c) => c[0].idempotencyKey as string);
    expect(keys[0]).toMatch(/^plan-renewal:r9:offer:no-turn-[0-9a-f-]{36}:8500:same$/);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("won't text an offer when the first visit leaves no day to answer", async () => {
    // The morning of her 9am first visit.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-02T12:00:00Z"));
    const out = await settle({ customerName: "Lena", decision: "offer_price", offerDollars: 85 }).finally(() =>
      vi.useRealTimers(),
    );
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockOffer).not.toHaveBeenCalled();
    expect(out).toMatch(/^FAILED:.*too soon/);
  });

  it("End plan: the owner's no ends it and texts nobody", async () => {
    mockAnswer.mockResolvedValue({ ok: true, answer: "no", cancelledVisits: 0, alreadyRecorded: false });
    const out = await settle({ customerName: "Lena", decision: "end", endReason: "price" });
    expect(mockAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ renewalId: "r9", answer: "no", source: "owner", reason: "price" }),
    );
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(out).toMatch(/^OK:/);
  });

  it("Switch him: offers the cadence he asked for and waits for his yes", async () => {
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    const out = await settle({ customerName: "Lena", decision: "switch", frequency: "weekly", every: 2, dollars: 89 });
    expect(mockOffer).toHaveBeenCalledWith(
      expect.objectContaining({ priceCents: 8900, change: { frequency: "weekly", interval: 2 } }),
    );
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(mockDeliver.mock.calls[0]![0].body).toBe(
      "Hi Lena, it's Ridgeline Lawn & Wash. We can keep your mowing every 2 weeks at $89 a visit, starting Tue, Mar 2. Would you like us to keep your spot? Just let us know by Feb 15.",
    );
    expect(out).toMatch(/^OK:/);
  });

  it("Keep: offers the renewal price; the owner never says yes for the customer", async () => {
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    await settle({ customerName: "Lena", decision: "keep" });
    expect(mockOffer).toHaveBeenCalledWith(expect.objectContaining({ priceCents: 8900, change: null }));
    expect(mockAnswer).not.toHaveBeenCalled();
  });

  it("asks which customer when the name matches two", async () => {
    mockFindByName.mockResolvedValue([lena, { ...lena, id: "r10", customerName: "Lena Park" }]);
    expect(await settle({ customerName: "Lena", decision: "end" })).toMatch(/More than one customer/);
    expect(mockAnswer).not.toHaveBeenCalled();
  });
});
