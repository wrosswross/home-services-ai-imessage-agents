import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLoad = vi.hoisted(() => vi.fn());
const mockFindIdempotent = vi.hoisted(() => vi.fn());
const mockDispatch = vi.hoisted(() => vi.fn());
const mockResolveActor = vi.hoisted(() => vi.fn());

vi.mock("@/lib/present/load-approval-receipt", () => ({
  loadApprovalReceipt: mockLoad,
}));

vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotent,
}));

vi.mock("@/lib/delivery/dispatch-to-customer", () => ({
  dispatchToCustomer: mockDispatch,
}));

vi.mock("@/lib/identity/resolve-or-create-actor", () => ({
  resolveOrCreateCustomerActor: mockResolveActor,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { deliverApprovalReceipt } from "@/lib/present/deliver-approval-receipt";

const TENANT = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const KEY = `present:${SESSION}:approval-receipt`;

const LOADED = {
  sessionId: SESSION,
  tenantId: TENANT,
  token: "shareTok",
  optionName: "Weekly mow",
  oneTimeCents: 12000,
  recurringCents: 0,
  approvalReference: "33333333",
  providerName: "Yard Co",
  quoteId: "44444444-4444-4444-8444-444444444444",
  destination: { channel: "phone" as const, value: "+14045550100" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindIdempotent.mockResolvedValue(null);
  mockLoad.mockResolvedValue({ ok: true, data: LOADED });
  mockResolveActor.mockResolvedValue({ id: "actor-1" });
  mockDispatch.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("deliverApprovalReceipt", () => {
  it("texts the customer's phone through dispatchToCustomer with the tenant and key", async () => {
    const result = await deliverApprovalReceipt({
      tenantId: TENANT,
      sessionId: SESSION,
      idempotencyKey: KEY,
    });

    expect(mockLoad).toHaveBeenCalledWith({
      tenantId: TENANT,
      sessionId: SESSION,
    });
    expect(mockResolveActor).toHaveBeenCalledWith({
      phone: "+14045550100",
    });
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        customerActorId: "actor-1",
        channelPreference: "sms",
        idempotencyKey: KEY,
      }),
    );
    const body = mockDispatch.mock.calls[0]![0].body as string;
    expect(body).toContain("You approved Weekly mow.");
    expect(body).toContain("https://village.example.com/p/shareTok");
    expect(body).toContain("Yard Co will follow up with the written quote.");
    expect(body.toLowerCase()).not.toContain("quote sent");
    expect(body.toLowerCase()).not.toContain("quote accepted");
    expect(result).toEqual({
      queued: true,
      channel: "phone",
      maskedDestination: "+1••••••0100",
    });
  });

  it("uses AgentMail email only when public.* has no customer phone", async () => {
    mockLoad.mockResolvedValueOnce({
      ok: true,
      data: {
        ...LOADED,
        destination: { channel: "email", value: "pat@example.com" },
      },
    });
    mockDispatch.mockResolvedValueOnce({
      ok: true,
      channel: "email",
      messageId: "em-1",
    });

    const result = await deliverApprovalReceipt({
      tenantId: TENANT,
      sessionId: SESSION,
      idempotencyKey: KEY,
    });

    expect(mockResolveActor).toHaveBeenCalledWith({
      email: "pat@example.com",
    });
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        channelPreference: "email",
        subject: "Your approval receipt",
      }),
    );
    expect(result).toEqual({
      queued: true,
      channel: "email",
      maskedDestination: "p***@example.com",
    });
  });

  it("does not dispatch again when the idempotency key already delivered", async () => {
    mockFindIdempotent.mockResolvedValue({
      channel: "sms",
      messageId: "msg-prior",
    });

    const first = await deliverApprovalReceipt({
      tenantId: TENANT,
      sessionId: SESSION,
      idempotencyKey: KEY,
    });
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(first).toEqual({
      queued: true,
      channel: "phone",
      maskedDestination: "+1••••••0100",
    });
  });

  it("returns the fail-closed reason when the session is not yet accepted", async () => {
    mockLoad.mockResolvedValueOnce({ ok: false, reason: "not_accepted" });

    await expect(
      deliverApprovalReceipt({
        tenantId: TENANT,
        sessionId: SESSION,
        idempotencyKey: KEY,
      }),
    ).resolves.toEqual({
      queued: false,
      channel: null,
      maskedDestination: null,
      reason: "not_accepted",
    });
    expect(mockDispatch).not.toHaveBeenCalled();
  });
});

describe("deliverApprovalReceipt for a plan sign-up", () => {
  const PLAN = {
    serviceName: "Lawn mowing",
    frequency: "every_2_weeks",
    pricePerVisitCents: 8500,
    firstVisitDate: "2027-03-02",
    inHome: true,
  };

  it("words a plan as a sign-up, with the door's three-day line", async () => {
    mockLoad.mockResolvedValue({ ok: true, data: { ...LOADED, quoteId: null, agreementId: "agr-1" } });
    await deliverApprovalReceipt({ tenantId: TENANT, sessionId: SESSION, idempotencyKey: KEY, plan: PLAN });
    const body = mockDispatch.mock.calls[0]![0].body as string;
    expect(body).toBe(
      "You're signed up for lawn mowing every 2 weeks at $85 a visit. First visit Tue, Mar 2. Receipt: https://village.example.com/p/shareTok. To make a change or end your plan, just text us. You may cancel additional in-home work within three business days. This copy on your phone is your notice. Contact your provider in writing to cancel.",
    );
  });

  it("never words a one-time approval as a plan", async () => {
    mockLoad.mockResolvedValue({ ok: true, data: { ...LOADED, agreementId: null } });
    await deliverApprovalReceipt({ tenantId: TENANT, sessionId: SESSION, idempotencyKey: KEY, plan: PLAN });
    expect(mockDispatch.mock.calls[0]![0].body).toMatch(/will follow up with the written quote/);
  });
});
