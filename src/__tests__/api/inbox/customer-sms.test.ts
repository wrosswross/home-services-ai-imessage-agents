import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireInboxTenant = vi.hoisted(() => vi.fn());
const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: mockRequireInboxTenant,
}));

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

import { POST } from "@/app/api/inbox/customer-sms/route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireInboxTenant.mockReturnValue({ tenantId: "tenant-1" });
  mockDeliverCustomerSms.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "message-1",
  });
});

describe("POST /api/inbox/customer-sms", () => {
  it("delivers arrived as a canonical customer status event", async () => {
    const response = await POST(
      new Request("http://localhost/api/inbox/customer-sms", {
        method: "POST",
        body: JSON.stringify({
          phoneE164: "+14045550100",
          body: "We have arrived.",
          idempotencyKey: "provider-app-arrived-1",
          eventKind: "arrived",
          bookingId: "5a3e0000-0000-4000-8000-000000000001",
        }),
      }),
    );

    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(200);
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      phoneE164: "+14045550100",
      body: "We have arrived.",
      idempotencyKey:
        "customer-status:5a3e0000-0000-4000-8000-000000000001:arrived",
      eventKind: "arrived",
      messageType: "statusUpdates",
      bookingId: "5a3e0000-0000-4000-8000-000000000001",
    });
  });
});
