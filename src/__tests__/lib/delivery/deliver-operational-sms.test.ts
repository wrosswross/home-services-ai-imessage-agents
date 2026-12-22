import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockDispatchToCustomer = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/delivery/dispatch-to-customer", () => ({
  dispatchToCustomer: mockDispatchToCustomer,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: {
      findUnique: mockFindUnique,
      create: mockCreate,
    },
  },
}));

vi.mock("@/lib/identity/normalize", () => ({
  tryNormalizePhone: (phone: string) =>
    phone.startsWith("+") ? phone : null,
}));

import { deliverOperationalSms } from "@/lib/delivery/deliver-operational-sms";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mockDeliverCustomerSms.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-cust",
  });
  mockDispatchToCustomer.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-parent",
  });
});

describe("deliverOperationalSms", () => {
  it("delegates minor_approval to deliverCustomerSms", async () => {
    const result = await deliverOperationalSms({
      tenantId: TENANT_ID,
      phoneE164: "+14045550100",
      body: "Approve this job",
      idempotencyKey: "minor:1",
      purpose: "minor_approval",
    });

    expect(mockDeliverCustomerSms).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      phoneE164: "+14045550100",
      body: "Approve this job",
      idempotencyKey: "minor:1",
    });
    expect(mockDispatchToCustomer).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      channel: "sms",
      messageId: "msg-cust",
    });
  });

  it("creates a parent actor then dispatches for parent_consent", async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    mockCreate.mockResolvedValueOnce({ id: "parent-actor-1" });

    const result = await deliverOperationalSms({
      tenantId: TENANT_ID,
      phoneE164: "+14045550100",
      body: "Consent link",
      idempotencyKey: "parent:1",
      purpose: "parent_consent",
    });

    expect(mockCreate).toHaveBeenCalledWith({
      data: {
        kind: "parent",
        phoneE164: "+14045550100",
        intakeVersion: 1,
      },
      select: { id: true },
    });
    expect(mockDispatchToCustomer).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      customerActorId: "parent-actor-1",
      body: "Consent link",
      channelPreference: "sms",
      idempotencyKey: "parent:1",
    });
    expect(result).toEqual({
      ok: true,
      channel: "sms",
      messageId: "msg-parent",
    });
  });

  it("reuses an existing phone actor for parent_consent without changing kind", async () => {
    mockFindUnique.mockResolvedValueOnce({ id: "existing-actor" });

    await deliverOperationalSms({
      tenantId: TENANT_ID,
      phoneE164: "+14045550100",
      body: "Consent link",
      idempotencyKey: "parent:2",
      purpose: "parent_consent",
    });

    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockDispatchToCustomer).toHaveBeenCalledWith(
      expect.objectContaining({ customerActorId: "existing-actor" }),
    );
  });
});
