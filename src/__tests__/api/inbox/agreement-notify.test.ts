import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDeliverAgreementNotifyBatch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-agreement-notify-batch", () => ({
  AGREEMENT_NOTIFY_BATCH_MAX: 100,
  deliverAgreementNotifyBatch: mockDeliverAgreementNotifyBatch,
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

// The route returns a Response on every path (auth reject, zod reject, success,
// and the catch). The dynamically-imported handler signature still widens to
// `Response | undefined`, so narrow once here instead of at each call site.
async function postRoute(req: Request): Promise<Response> {
  const { POST } = await import("@/app/api/inbox/agreement-notify/route");
  const res = await POST(req);
  if (!res) throw new Error("route returned no Response");
  return res;
}

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/agreement-notify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeliverAgreementNotifyBatch.mockResolvedValue({
    results: [
      {
        idempotencyKey: "k1",
        phoneE164: "+14045550100",
        ok: true,
        channel: "sms",
        messageId: "msg-1",
      },
    ],
  });
});

describe("POST /api/inbox/agreement-notify", () => {
  it("returns 401 without tenant auth", async () => {
    const res = await postRoute(
      new Request("http://localhost/api/inbox/agreement-notify", {
        method: "POST",
        body: JSON.stringify({ notifications: [] }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 for empty or oversized batches", async () => {

    const empty = await postRoute(authedPost({ notifications: [] }));
    expect(empty.status).toBe(400);

    const oversized = await postRoute(
      authedPost({
        notifications: Array.from({ length: 101 }, (_, i) => ({
          phoneE164: `+1404555${String(i).padStart(4, "0")}`,
          body: "hi",
          idempotencyKey: `k${i}`,
        })),
      }),
    );
    expect(oversized.status).toBe(400);
  });

  it("delivers a valid batch and returns per-item results", async () => {
    const res = await postRoute(
      authedPost({
        notifications: [
          {
            phoneE164: "+14045550100",
            body: "Visit tomorrow at 9am",
            idempotencyKey: "agr:occ-1:t-1",
          },
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(mockDeliverAgreementNotifyBatch).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      notifications: [
        {
          phoneE164: "+14045550100",
          body: "Visit tomorrow at 9am",
          idempotencyKey: "agr:occ-1:t-1",
        },
      ],
    });
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      succeeded: 1,
      failed: 0,
      results: [
        {
          idempotencyKey: "k1",
          phoneE164: "+14045550100",
          ok: true,
          channel: "sms",
          messageId: "msg-1",
        },
      ],
    });
  });

  it("reports ok:false when any item fails without failing the HTTP status", async () => {
    mockDeliverAgreementNotifyBatch.mockResolvedValueOnce({
      results: [
        {
          idempotencyKey: "k1",
          phoneE164: "bad",
          ok: false,
          reason: "invalid_phone",
        },
        {
          idempotencyKey: "k2",
          phoneE164: "+14045550100",
          ok: true,
          channel: "sms",
          messageId: "msg-2",
        },
      ],
    });

    const res = await postRoute(
      authedPost({
        notifications: [
          { phoneE164: "bad", body: "a", idempotencyKey: "k1" },
          { phoneE164: "+14045550100", body: "b", idempotencyKey: "k2" },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.succeeded).toBe(1);
    expect(body.failed).toBe(1);
  });
});
