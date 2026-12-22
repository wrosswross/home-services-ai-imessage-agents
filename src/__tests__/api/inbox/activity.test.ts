import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: { findMany: vi.fn() },
  },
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
const CUSTOMER = "22222222-2222-4222-8222-222222222222";

function authedRequest(path: string) {
  return new Request(`http://localhost${path}`, {
    headers: { "X-Village-Tenant-Id": TENANT_ID },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/inbox/activity", () => {
  it("returns 400 without a customer or entity filter", async () => {
    const { GET } = await import("@/app/api/inbox/activity/route");
    const res = await GET(authedRequest("/api/inbox/activity"));
    expect(res).toBeDefined();
    expect(res!.status).toBe(400);
  });

  it("returns tenant-scoped activity items", async () => {
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.conversationEvent.findMany).mockResolvedValueOnce([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        conversationId: "33333333-3333-4333-8333-333333333333",
        customerActorId: CUSTOMER,
        kind: "customer_inquiry",
        summary: "Asked for a quote",
        metadata: {},
        createdAt: new Date("2026-08-29T16:00:00.000Z"),
      },
    ] as never);

    const { GET } = await import("@/app/api/inbox/activity/route");
    const res = await GET(
      authedRequest(`/api/inbox/activity?customerActorId=${CUSTOMER}`),
    );
    expect(res).toBeDefined();
    const body = await res!.json();

    expect(res!.status).toBe(200);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].summary).toBe("Asked for a quote");
    expect(vi.mocked(prisma.conversationEvent.findMany)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT_ID, customerActorId: CUSTOMER }),
      }),
    );
  });
});
