import { beforeEach, describe, expect, it, vi } from "vitest";

const tasks = vi.hoisted(() => [] as { id: string; status: string; metadata: Record<string, unknown> }[]);
const mockCreateTask = vi.hoisted(() => vi.fn());
const mockOffer = vi.hoisted(() => vi.fn());
const mockMarkSent = vi.hoisted(() => vi.fn());
const mockEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: {
      findMany: async ({ where }: { where: { metadata: { equals: string } } }) =>
        tasks
          .filter((t) => t.status === "open" && t.metadata.renewalId === where.metadata.equals)
          .map((t) => ({ ...t, referencedConversationId: "cust-conv", subjectActorId: "cust-1" })),
      update: async ({ where, data }: { where: { id: string }; data: { metadata: Record<string, unknown> } }) => {
        tasks.find((t) => t.id === where.id)!.metadata = data.metadata;
      },
    },
  },
}));
vi.mock("@/lib/inbox/create-inbox-task", () => ({ createInboxTask: mockCreateTask }));
vi.mock("@/lib/renewals/village-renewals", () => ({ offerVillageRenewalPrice: mockOffer }));
vi.mock("@/lib/provider/public-write", () => ({ markRenewalTextSent: mockMarkSent }));
vi.mock("@/lib/renewals/renewal-events", () => ({
  recordRenewalEvent: mockEvent,
  findCustomerConversation: async () => null,
}));

import { commitPendingOffer, loadPendingOffer, samePendingOffer } from "@/lib/renewals/pending-offer";
import { fileRenewalNeedsYou } from "@/lib/renewals/renewal-needs-you";
import type { RenewalRow } from "@/lib/renewals/renewal-rows";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const row = {
  id: "r1",
  providerProfileId: TENANT,
  customerName: "Marcus Bell",
  customerPhone: "+14045550123",
  planName: "Mowing",
  newPriceCents: 8900,
} as unknown as RenewalRow;
const PENDING = {
  priceCents: 8000,
  change: null,
  respondBy: "2027-02-16T04:59:59.000Z",
  messageId: "m-offer",
  offerKey: "plan-renewal:r1:offer:msg-1:8000:same",
  texted: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  tasks.length = 0;
  mockCreateTask.mockImplementation(async (input: { metadata: Record<string, unknown> }) => {
    const t = tasks.find((x) => x.status === "open");
    if (t) t.metadata = input.metadata;
    else tasks.push({ id: "t1", status: "open", metadata: input.metadata });
    return { ok: true, taskId: "t1", created: !t };
  });
});

describe("pending offer", () => {
  it("survives a later Needs You item replacing the one that held it", async () => {
    tasks.push({ id: "t1", status: "open", metadata: { renewalId: "r1", situation: "offer_unsaved", pendingOffer: PENDING } });
    await fileRenewalNeedsYou({
      row,
      situation: "change",
      detail: "Can you come Fridays?",
      conversationId: "cust-conv",
      customerActorId: "cust-1",
    });
    expect(tasks[0]!.metadata).toMatchObject({ situation: "change", pendingOffer: PENDING });
    expect(await loadPendingOffer(TENANT, "r1")).toEqual(PENDING);
  });

  it("a Needs You item with no offer waiting carries none", async () => {
    await fileRenewalNeedsYou({ row, situation: "no", detail: "", conversationId: "cust-conv", customerActorId: "cust-1" });
    expect(tasks[0]!.metadata).not.toHaveProperty("pendingOffer");
    expect(await loadPendingOffer(TENANT, "r1")).toBeNull();
  });

  it("commit saves the offer it texted, stamps that text as the ask, and forgets it", async () => {
    tasks.push({ id: "t1", status: "open", metadata: { renewalId: "r1", pendingOffer: PENDING } });
    mockOffer.mockResolvedValue({ ok: true, respondBy: null, firstVisitAt: null });
    expect(await commitPendingOffer({ row, pending: PENDING })).toBe(true);
    expect(mockOffer).toHaveBeenCalledWith({
      providerProfileId: TENANT,
      renewalId: "r1",
      priceCents: 8000,
      change: null,
      respondBy: new Date(PENDING.respondBy),
    });
    expect(mockMarkSent).toHaveBeenCalledWith(expect.objectContaining({ which: "offer", messageId: "m-offer" }));
    expect(mockEvent).toHaveBeenCalledWith(expect.objectContaining({ moment: "offer_sent", messageId: "m-offer" }));
    expect(await loadPendingOffer(TENANT, "r1")).toBeNull();
  });

  it("commit that Village refuses keeps the offer waiting and records nothing", async () => {
    tasks.push({ id: "t1", status: "open", metadata: { renewalId: "r1", pendingOffer: PENDING } });
    mockOffer.mockResolvedValue({ ok: false, status: 409, error: "closed" });
    expect(await commitPendingOffer({ row, pending: PENDING })).toBe(false);
    // A 4xx isn't retried.
    expect(mockOffer).toHaveBeenCalledTimes(1);
    expect(mockMarkSent).not.toHaveBeenCalled();
    expect(await loadPendingOffer(TENANT, "r1")).toEqual(PENDING);
  });

  it("the same offer means the same price and cadence", () => {
    expect(samePendingOffer(PENDING, { priceCents: 8000, change: null })).toBe(true);
    expect(samePendingOffer(PENDING, { priceCents: 8500, change: null })).toBe(false);
    expect(samePendingOffer(PENDING, { priceCents: 8000, change: { frequency: "weekly", interval: 1 } })).toBe(false);
  });
});
