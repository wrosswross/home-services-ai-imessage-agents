import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  buildInternalSignatureHeaders,
  INTERNAL_TENANT_HEADER,
} from "@/records/lib/comms/internal-signature";

const mockCreateNotification = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/records/lib/notifications", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { providerProfile: { findUnique: (...args: unknown[]) => mockFindUnique(...args) } },
}));

import { POST } from "@/app/api/internal/comms/notifications/route";

const SECRET = "0123456789abcdef0123456789abcdef";
const TENANT = "11111111-1111-4111-8111-111111111111";

function signedRequest(body: unknown, tenantId = TENANT): NextRequest {
  const headers = buildInternalSignatureHeaders(SECRET, tenantId);
  return new NextRequest("http://localhost/api/internal/comms/notifications", {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/internal/comms/notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("COMMS_INTERNAL_SECRET", SECRET);
    mockFindUnique.mockResolvedValue({ userId: "user-1" });
    mockCreateNotification.mockResolvedValue({ id: "n1" });
  });

  it("creates a message_received notification for the tenant owner", async () => {
    const res = await POST(
      signedRequest({
        type: "message_received",
        title: "New message",
        body: "Ada: Can you come Wednesday?",
        data: { conversation_id: "c1", deepLink: "/inbox?thread=c1" },
      }),
    );
    expect(res.status).toBe(200);
    expect(mockCreateNotification).toHaveBeenCalledWith({
      userId: "user-1",
      type: "message_received",
      title: "New message",
      body: "Ada: Can you come Wednesday?",
      data: { conversation_id: "c1", deepLink: "/inbox?thread=c1" },
      dedupKey: undefined,
      pushOnCreate: undefined,
    });
  });

  it("rejects unsigned requests", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/internal/comms/notifications", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INTERNAL_TENANT_HEADER]: TENANT,
        },
        body: JSON.stringify({
          type: "message_received",
          title: "New message",
          body: "Hi",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});
