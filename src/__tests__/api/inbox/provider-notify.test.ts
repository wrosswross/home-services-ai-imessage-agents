import { describe, it, expect, vi, beforeEach } from "vitest";

const mockNotifyProvider = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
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
const SOURCE_CONV_ID = "33333333-3333-4333-8333-333333333333";

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/provider-notify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

async function invokeRoute(req: Request): Promise<Response> {
  const { POST } = await import("@/app/api/inbox/provider-notify/route");
  const res = await POST(req);
  if (!res) throw new Error("provider-notify route returned no response");
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockNotifyProvider.mockResolvedValue({ ok: true });
});

describe("POST /api/inbox/provider-notify", () => {
  it("returns 401 without tenant auth", async () => {
    const res = await invokeRoute(
      new Request("http://localhost/api/inbox/provider-notify", {
        method: "POST",
        body: JSON.stringify({ message: "New lead waiting" }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid body", async () => {
    const res = await invokeRoute(authedPost({}));
    expect(res.status).toBe(400);
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("notifies the provider and returns ok:true", async () => {
    const res = await invokeRoute(
      authedPost({
        message: "Customer replied on the booking thread",
        sourceConversationId: SOURCE_CONV_ID,
        pendingFacts: { customerActorId: "actor-1" },
      }),
    );

    expect(res.status).toBe(200);
    expect(mockNotifyProvider).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      message: "Customer replied on the booking thread",
      sourceConversationId: SOURCE_CONV_ID,
      pendingFacts: { customerActorId: "actor-1" },
    });
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("soft-fails with 200 when notifyProvider reports failure", async () => {
    mockNotifyProvider.mockResolvedValueOnce({
      ok: false,
      reason: "no_provider_sms_route",
    });

    const res = await invokeRoute(
      authedPost({ message: "Ping", sourceConversationId: null }),
    );

    expect(res.status).toBe(200);
    expect(mockNotifyProvider).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      message: "Ping",
      sourceConversationId: undefined,
      pendingFacts: undefined,
    });
    await expect(res.json()).resolves.toEqual({
      ok: false,
      reason: "no_provider_sms_route",
    });
  });
});
