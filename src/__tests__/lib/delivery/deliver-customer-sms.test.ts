import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

// deliverCustomerSms resolves-or-creates the customer Actor by phone and then
// hands off to dispatchToCustomer (which enforces the known-contacts +
// suppression policy and writes comms.messages + transport_ledger).

const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockDispatchToCustomer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { actor: { upsert: mockActorUpsert } },
}));

vi.mock("@/lib/delivery/dispatch-to-customer", () => ({
  dispatchToCustomer: mockDispatchToCustomer,
}));

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";

beforeEach(() => {
  vi.clearAllMocks();
  mockActorUpsert.mockResolvedValue({ id: "actor-1" });
  mockDispatchToCustomer.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("deliverCustomerSms", () => {
  it("normalizes the phone, upserts the actor, and dispatches", async () => {
    const result = await deliverCustomerSms({
      tenantId: "tenant-1",
      phoneE164: "404-555-0100",
      body: "Reminder: invoice due",
      idempotencyKey: "invoice-reminder:inv-1:123",
    });

    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phoneE164: "+14045550100" },
        create: expect.objectContaining({ kind: "homeowner", phoneE164: "+14045550100" }),
      }),
    );
    expect(mockDispatchToCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        customerActorId: "actor-1",
        body: "Reminder: invoice due",
        channelPreference: "sms",
        idempotencyKey: "invoice-reminder:inv-1:123",
      }),
    );
    expect(result).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
  });

  it("returns invalid_phone without dispatching when the phone can't be normalized", async () => {
    const result = await deliverCustomerSms({
      tenantId: "tenant-1",
      phoneE164: "not-a-phone!!",
      body: "hi",
      idempotencyKey: "k",
    });

    expect(result).toEqual({ ok: false, reason: "invalid_phone" });
    expect(mockActorUpsert).not.toHaveBeenCalled();
    expect(mockDispatchToCustomer).not.toHaveBeenCalled();
  });
});
