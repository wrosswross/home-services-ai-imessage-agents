import { describe, it, expect, vi, beforeEach } from "vitest";

const mockNotifyCustomerBooking = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/notify-customer-booking", () => ({
  notifyCustomerBooking: mockNotifyCustomerBooking,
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
  return new Request("http://localhost/api/inbox/booking-notify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

// The route handler's inferred type allows `undefined`, so narrow it once here
// instead of sprinkling non-null assertions through the assertions below.
async function invokeRoute(req: Request): Promise<Response> {
  const { POST } = await import("@/app/api/inbox/booking-notify/route");
  const res = await POST(req);
  if (!res) throw new Error("booking-notify route returned no response");
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockNotifyCustomerBooking.mockResolvedValue({
    ok: true,
    isGroup: true,
    messageId: "msg-1",
  });
});

describe("POST /api/inbox/booking-notify", () => {
  it("returns 401 without valid internal auth", async () => {
    const res = await invokeRoute(
      new Request("http://localhost/api/inbox/booking-notify", {
        method: "POST",
        body: JSON.stringify({
          phoneE164: "+14045550100",
          body: "hi",
          idempotencyKey: "k1",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockNotifyCustomerBooking).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid body", async () => {
    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        // body missing
        idempotencyKey: "k1",
      }),
    );
    expect(res.status).toBe(400);
    expect(mockNotifyCustomerBooking).not.toHaveBeenCalled();
  });

  it("returns 200 with the soft-failure body when the lib reports failure", async () => {
    mockNotifyCustomerBooking.mockResolvedValueOnce({
      ok: false,
      reason: "sms_suppressed",
    });

    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        body: "Your booking is confirmed.",
        idempotencyKey: "booking-accept:b1",
        kind: "booking_confirmed",
      }),
    );

    expect(res.status).toBe(200);
    const json: unknown = await res.json();
    expect(json).toEqual({ ok: false, reason: "sms_suppressed" });
  });

  it("forwards parsed fields on the success path", async () => {
    const res = await invokeRoute(
      authedPost({
        phoneE164: "+14045550100",
        body: "Good news, Joe confirmed your Lawn Care.",
        idempotencyKey: `booking-accept:${BOOKING_ID}`,
        kind: "booking_confirmed",
        bookingId: BOOKING_ID,
      }),
    );

    expect(res.status).toBe(200);
    expect(mockNotifyCustomerBooking).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      phoneE164: "+14045550100",
      body: "Good news, Joe confirmed your Lawn Care.",
      idempotencyKey: `booking-accept:${BOOKING_ID}`,
      kind: "booking_confirmed",
      bookingId: BOOKING_ID,
    });
    const json: unknown = await res.json();
    expect(json).toEqual({ ok: true, isGroup: true, messageId: "msg-1" });
  });
});
