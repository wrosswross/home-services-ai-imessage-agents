import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireInboxTenant = vi.hoisted(() => vi.fn());
const mockSendCommunicationSample = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: mockRequireInboxTenant,
}));

vi.mock("@/lib/provider/send-communication-sample", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/provider/send-communication-sample")
  >("@/lib/provider/send-communication-sample");
  return { ...actual, sendCommunicationSample: mockSendCommunicationSample };
});

import { POST } from "@/app/api/settings/customer-communications/sample/route";
import { CommunicationSampleRateLimitError } from "@/lib/provider/send-communication-sample";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireInboxTenant.mockReturnValue({ tenantId: "tenant-1" });
  mockSendCommunicationSample.mockResolvedValue({
    controlId: "receiptDelivery",
    results: [{ channel: "text", status: "sent" }],
    idempotent: false,
  });
});

function request(body: unknown) {
  return new Request(
    "http://localhost/api/settings/customer-communications/sample",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

describe("communication sample API", () => {
  it("rejects unsigned requests before delivery", async () => {
    mockRequireInboxTenant.mockReturnValue({
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await POST(request({ controlId: "receiptDelivery" }));

    expect(response.status).toBe(401);
    expect(mockSendCommunicationSample).not.toHaveBeenCalled();
  });

  it("uses the signed tenant and a canonical ID", async () => {
    const response = await POST(request({ controlId: "receiptDelivery" }));

    expect(response.status).toBe(200);
    expect(mockSendCommunicationSample).toHaveBeenCalledWith(
      "tenant-1",
      "receiptDelivery",
    );
  });

  it("rejects unknown IDs and destination spoofing", async () => {
    const unknown = await POST(request({ controlId: "other-tenant-message" }));
    const spoofed = await POST(
      request({
        controlId: "receiptDelivery",
        toPhone: "+15551234567",
        message: "spoofed",
      }),
    );

    expect(unknown.status).toBe(400);
    expect(spoofed.status).toBe(400);
    expect(mockSendCommunicationSample).not.toHaveBeenCalled();
  });

  it("returns a retry window when the tenant is rate limited", async () => {
    mockSendCommunicationSample.mockRejectedValue(
      new CommunicationSampleRateLimitError(45),
    );

    const response = await POST(request({ controlId: "receiptDelivery" }));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("45");
  });
});
