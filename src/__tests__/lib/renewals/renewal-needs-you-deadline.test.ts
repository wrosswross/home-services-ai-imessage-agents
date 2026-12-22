import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  tasks: [] as Array<{
    id: string;
    status: string;
    metadata: Record<string, unknown>;
    referencedConversationId: string;
    subjectActorId: string | null;
  }>,
  create: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: {
      findMany: async ({ where }: { where: { metadata: { equals: string } } }) =>
        m.tasks.filter((t) => t.status === "open" && t.metadata.renewalId === where.metadata.equals),
    },
  },
}));
vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: m.create,
  resolveInboxTask: m.resolve,
}));

import { closeRenewalNeedsYouAtDeadline } from "@/lib/renewals/renewal-needs-you";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const row = { id: "r1", providerProfileId: TENANT, customerName: "Lena Marsh" };

beforeEach(() => {
  m.tasks.length = 0;
  m.create.mockReset().mockResolvedValue({ ok: true, taskId: "t9", created: true });
  m.resolve.mockReset().mockImplementation(async ({ taskId }: { taskId: string }) => {
    m.tasks.find((t) => t.id === taskId)!.status = "resolved";
  });
});

describe("closeRenewalNeedsYouAtDeadline", () => {
  it("closes a waiting Said no quietly", async () => {
    m.tasks.push({
      id: "t1",
      status: "open",
      metadata: { renewalId: "r1", situation: "no" },
      referencedConversationId: "conv-1",
      subjectActorId: "cust-1",
    });
    expect(await closeRenewalNeedsYouAtDeadline(row)).toEqual({
      closed: 1,
      offerNotSaved: false,
    });
    expect(m.resolve).toHaveBeenCalledWith({
      tenantId: TENANT,
      taskId: "t1",
      action: "resolve",
    });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("an item holding an offer that never saved becomes an owner item, not a quiet close", async () => {
    m.tasks.push({
      id: "t1",
      status: "open",
      metadata: {
        renewalId: "r1",
        situation: "offer_unsaved",
        pendingOffer: {
          priceCents: 8000,
          change: null,
          respondBy: "2027-02-16T04:59:59.000Z",
          messageId: "m1",
          offerKey: "k",
        },
      },
      referencedConversationId: "conv-1",
      subjectActorId: "cust-1",
    });
    expect(await closeRenewalNeedsYouAtDeadline(row)).toEqual({
      closed: 1,
      offerNotSaved: true,
    });
    expect(m.tasks[0]!.status).toBe("resolved");
    expect(m.resolve.mock.invocationCallOrder[0]!).toBeLessThan(m.create.mock.invocationCallOrder[0]!);
    const filed = m.create.mock.calls[0]![0];
    expect(filed).toMatchObject({
      tenantId: TENANT,
      kind: "callback_requested",
      title: "Offer not saved before the deadline: Lena Marsh",
      preview:
        "Their plan ended at the renewal deadline before the $80 a visit offer you texted them saved. Want to start a new plan for them?",
      referencedConversationId: "conv-1",
      subjectActorId: "cust-1",
      metadata: {
        renewalId: "r1",
        situation: "offer_not_saved_by_deadline",
        unsavedOffer: { priceCents: 8000 },
      },
    });
    // Nothing may save it now that the plan ended.
    expect(filed.metadata).not.toHaveProperty("pendingOffer");
    expect(filed.preview).not.toMatch(/[–—]/);
  });

  it("a staged offer whose text never went closes quietly", async () => {
    m.tasks.push({
      id: "t1",
      status: "open",
      metadata: { renewalId: "r1", situation: "no", pendingOffer: { priceCents: 8000, texted: false } },
      referencedConversationId: "conv-1",
      subjectActorId: "cust-1",
    });
    expect(await closeRenewalNeedsYouAtDeadline(row)).toEqual({ closed: 1, offerNotSaved: false });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("does nothing when no item is open", async () => {
    expect(await closeRenewalNeedsYouAtDeadline(row)).toEqual({
      closed: 0,
      offerNotSaved: false,
    });
    expect(m.create).not.toHaveBeenCalled();
  });
});
