import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDeliver = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/job-crew-group", () => ({
  deliverJobCrewGroupMessage: mockDeliver,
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
const BOOKING_ID = "22222222-2222-4222-8222-222222222222";

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/team-group", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

async function invokeRoute(req: Request): Promise<Response> {
  const { POST } = await import("@/app/api/inbox/team-group/route");
  const res = await POST(req);
  if (!res) throw new Error("team-group route returned no response");
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeliver.mockResolvedValue({
    ok: true,
    isGroup: true,
    messageId: "msg-1",
  });
});

describe("POST /api/inbox/team-group", () => {
  it("returns 401 without tenant auth", async () => {
    const res = await invokeRoute(
      new Request("http://localhost/api/inbox/team-group", {
        method: "POST",
        body: JSON.stringify({
          bookingId: BOOKING_ID,
          crewPhonesE164: ["+14045550100"],
          body: "hi",
          idempotencyKey: "k1",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid body", async () => {
    const res = await invokeRoute(
      authedPost({
        body: "hi",
        idempotencyKey: "k1",
      }),
    );
    expect(res.status).toBe(400);
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it("delivers via the job-crew group helper", async () => {
    const res = await invokeRoute(
      authedPost({
        bookingId: BOOKING_ID,
        crewPhonesE164: ["+14045550101", "+14045550102"],
        body: "New job assignment",
        idempotencyKey: "crew-assign:booking:batch",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockDeliver).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      bookingId: BOOKING_ID,
      crewPhonesE164: ["+14045550101", "+14045550102"],
      body: "New job assignment",
      idempotencyKey: "crew-assign:booking:batch",
      primaryCrewMemberId: undefined,
    });
    await expect(res.json()).resolves.toEqual({
      ok: true,
      isGroup: true,
      messageId: "msg-1",
    });
  });
});
