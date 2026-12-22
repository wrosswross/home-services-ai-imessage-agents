import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeliver = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/clock-prompt", () => ({
  deliverClockPromptMessage: mockDeliver,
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
const JOB_DAY_ID = "33333333-3333-4333-8333-333333333333";

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/clock-prompt", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/inbox/clock-prompt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeliver.mockResolvedValue({
      ok: true,
      conversationId: "conv-1",
      messageId: "msg-1",
      externalMessageId: "blooio-1",
    });
  });

  it("returns 401 without tenant auth", async () => {
    const { POST } = await import("@/app/api/inbox/clock-prompt/route");
    const res = await POST(
      new Request("http://localhost/api/inbox/clock-prompt", {
        method: "POST",
        body: JSON.stringify({
          bookingId: BOOKING_ID,
          jobDayId: JOB_DAY_ID,
          scheduledStartSnapshot: "2026-08-26T15:17:00.000Z",
          crewPhonesE164: ["+14045550100"],
          idempotencyKey: "k1",
        }),
      }),
    );
    expect(res).toBeDefined();
    expect(res!.status).toBe(401);
  });

  it("returns the contract ids after delivery", async () => {
    const { POST } = await import("@/app/api/inbox/clock-prompt/route");
    const res = await POST(
      authedPost({
        bookingId: BOOKING_ID,
        jobDayId: JOB_DAY_ID,
        scheduledStartSnapshot: "2026-08-26T15:17:00.000Z",
        crewPhonesE164: ["+14045550101"],
        idempotencyKey: "clock-prompt:day",
      }),
    );
    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    await expect(res!.json()).resolves.toEqual({
      conversationId: "conv-1",
      messageId: "msg-1",
      externalMessageId: "blooio-1",
    });
  });
});
