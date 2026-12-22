import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDispatchToCrew = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/dispatch-to-crew", () => ({
  dispatchToCrew: mockDispatchToCrew,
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
const CREW_MEMBER_ID = "22222222-2222-4222-8222-222222222222";

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/crew-sms", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

async function invokeRoute(req: Request): Promise<Response> {
  const { POST } = await import("@/app/api/inbox/crew-sms/route");
  const res = await POST(req);
  if (!res) throw new Error("crew-sms route returned no response");
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDispatchToCrew.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
});

describe("POST /api/inbox/crew-sms", () => {
  it("returns 401 without tenant auth", async () => {
    const res = await invokeRoute(
      new Request("http://localhost/api/inbox/crew-sms", {
        method: "POST",
        body: JSON.stringify({
          crewMemberId: CREW_MEMBER_ID,
          phoneE164: "+14045550100",
          body: "hi",
          idempotencyKey: "k1",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid body", async () => {
    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        body: "hi",
        idempotencyKey: "k1",
      }),
    );
    expect(res.status).toBe(400);
    expect(mockDispatchToCrew).not.toHaveBeenCalled();
  });

  it("dispatches and returns the delivery result", async () => {
    const res = await invokeRoute(
      authedPost({
        crewMemberId: CREW_MEMBER_ID,
        phoneE164: "+14045550100",
        body: "On my way",
        idempotencyKey: "crew:eta:1",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockDispatchToCrew).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      crewMemberId: CREW_MEMBER_ID,
      toPhoneE164: "+14045550100",
      body: "On my way",
      idempotencyKey: "crew:eta:1",
    });
    await expect(res.json()).resolves.toEqual({
      ok: true,
      channel: "sms",
      messageId: "msg-1",
    });
  });

  it("soft-fails with 200 when dispatch reports failure", async () => {
    mockDispatchToCrew.mockResolvedValueOnce({
      ok: false,
      reason: "invalid_phone",
    });

    const res = await invokeRoute(
      authedPost({
        crewMemberId: CREW_MEMBER_ID,
        phoneE164: "bad",
        body: "hi",
        idempotencyKey: "k2",
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      reason: "invalid_phone",
    });
  });
});
