import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMessage = vi.hoisted(() => vi.fn());
const mockActor = vi.hoisted(() => vi.fn());
const mockParticipant = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findUnique: mockMessage },
    actor: { findUnique: mockActor },
    conversationParticipant: { findFirst: mockParticipant },
    conversationEvent: { create: mockCreate },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { recordRenewalEvent } from "@/lib/renewals/renewal-events";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  vi.clearAllMocks();
  mockActor.mockResolvedValue({ id: "cust-1" });
  mockParticipant.mockResolvedValue({ conversationId: "conv-1" });
  mockCreate.mockResolvedValue({});
});

describe("recordRenewalEvent", () => {
  it("writes the ask into the thread the text went to", async () => {
    mockMessage.mockResolvedValue({ conversationId: "conv-ask" });
    await recordRenewalEvent({
      tenantId: TENANT,
      renewalId: "r1",
      moment: "ask_sent",
      summary: "Asked Marcus to keep their spot",
      messageId: "m1",
      customerPhone: "+14045550123",
    });
    expect(mockCreate.mock.calls[0]![0].data).toMatchObject({
      tenantId: TENANT,
      conversationId: "conv-ask",
      customerActorId: "cust-1",
      kind: "status_change",
      metadata: { trigger: "plan_renewal", renewalId: "r1", moment: "ask_sent" },
    });
  });

  it("finds the customer's thread from their phone for the deadline stop", async () => {
    await recordRenewalEvent({
      tenantId: TENANT,
      renewalId: "r1",
      moment: "stopped",
      summary: "Marcus's plan stopped",
      customerPhone: "+14045550123",
    });
    expect(mockParticipant.mock.calls[0]![0].where).toMatchObject({
      actorId: "cust-1",
      conversation: { tenantId: TENANT, active: true },
    });
    expect(mockCreate.mock.calls[0]![0].data).toMatchObject({ conversationId: "conv-1", kind: "status_change" });
  });

  it("never throws", async () => {
    mockCreate.mockRejectedValue(new Error("db down"));
    await expect(
      recordRenewalEvent({ tenantId: TENANT, renewalId: "r1", moment: "no", summary: "x", conversationId: "c" }),
    ).resolves.toBeUndefined();
  });
});
