import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDeliverOperationalSms = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-operational-sms", () => ({
  deliverOperationalSms: mockDeliverOperationalSms,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/env", () => ({
  env: {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://user:pass@host:5432/db",
    DIRECT_URL: "postgresql://user:pass@host:5432/db",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test",
    INNGEST_EVENT_KEY: "test-key",
    INNGEST_SIGNING_KEY: "test-signing",
    APP_URL: "http://localhost:3000",
  },
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/operational-sms", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

async function invokeRoute(req: Request): Promise<Response> {
  const { POST } = await import("@/app/api/inbox/operational-sms/route");
  const res = await POST(req);
  if (!res) throw new Error("operational-sms route returned no response");
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeliverOperationalSms.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("POST /api/inbox/operational-sms", () => {
  it("returns 401 without tenant auth", async () => {
    const res = await invokeRoute(
      new Request("http://localhost/api/inbox/operational-sms", {
        method: "POST",
        body: JSON.stringify({
          phoneE164: "+14045550100",
          body: "hi",
          idempotencyKey: "k1",
          purpose: "parent_consent",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockDeliverOperationalSms).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid purpose", async () => {
    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        body: "hi",
        idempotencyKey: "k1",
        purpose: "customer",
      }),
    );
    expect(res.status).toBe(400);
    expect(mockDeliverOperationalSms).not.toHaveBeenCalled();
  });

  it("delivers parent_consent and returns the result", async () => {
    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        body: "Please approve for your teen",
        idempotencyKey: "parent:invite:1",
        purpose: "parent_consent",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockDeliverOperationalSms).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      phoneE164: "+14045550100",
      body: "Please approve for your teen",
      idempotencyKey: "parent:invite:1",
      purpose: "parent_consent",
    });
    await expect(res.json()).resolves.toEqual({
      ok: true,
      channel: "sms",
      messageId: "msg-1",
    });
  });

  it("soft-fails with 200 when delivery reports failure", async () => {
    mockDeliverOperationalSms.mockResolvedValueOnce({
      ok: false,
      reason: "customer_unreachable",
    });

    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        body: "Ops note",
        idempotencyKey: "ops:1",
        purpose: "operational",
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      reason: "customer_unreachable",
    });
  });
});
