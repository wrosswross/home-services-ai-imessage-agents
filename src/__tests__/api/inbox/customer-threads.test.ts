import { describe, it, expect, vi, beforeEach } from "vitest";

// GET /api/inbox/customers/threads: per-customer recent thread summaries for
// the village client-detail drawer.

const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { conversation: { findMany: mockFindMany } },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "test", COMMS_INTERNAL_SECRET: undefined },
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function authedGet(qs: string) {
  return new Request(`http://localhost/api/inbox/customers/threads?${qs}`, {
    method: "GET",
    headers: { "X-Village-Tenant-Id": TENANT_ID },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/inbox/customers/threads", () => {
  it("rejects an unauthenticated request", async () => {
    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    const res = await GET(
      new Request("http://localhost/api/inbox/customers/threads?phone=%2B14045550100"),
    );
    expect(res!.status).toBe(401);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("returns empty threads without querying when no phone/email given", async () => {
    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    const res = await GET(authedGet(""));
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ threads: [] });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("scopes the query to the tenant + homeowner_dm and matches by phone", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    await GET(authedGet("phone=404-555-0100"));

    const where = mockFindMany.mock.calls[0]![0].where;
    expect(where.tenantId).toBe(TENANT_ID);
    expect(where.mode).toBe("homeowner_dm");
    // The raw phone is normalized to E.164 for the participant match.
    expect(where.participants.some.OR).toContainEqual({
      phoneE164: "+14045550100",
    });
    expect(where.participants.some.removedAt).toBeNull();
  });

  it("matches by both phone and email when both are provided", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    await GET(authedGet("phone=%2B14045550100&email=Ada%40Example.com"));

    const or = mockFindMany.mock.calls[0]![0].where.participants.some.OR;
    expect(or).toContainEqual({ phoneE164: "+14045550100" });
    // Email is lowercased before matching.
    expect(or).toContainEqual({ email: "ada@example.com" });
  });

  it("caps messages per thread and returns snippets oldest → newest", async () => {
    const base = Date.parse("2026-06-01T00:00:00Z");
    const msg = (i: number) => ({
      id: `m${i}`,
      direction: i % 2 === 0 ? "outbound" : "inbound",
      channel: "sms",
      body: `message ${i}`,
      bodyText: null,
      status: "delivered",
      createdAt: new Date(base + i * 60_000),
    });
    // Route requests take:5 desc; simulate the DB returning newest-first.
    mockFindMany.mockResolvedValueOnce([
      {
        id: "conv-1",
        mode: "homeowner_dm",
        lastInboundAt: new Date(base + 5 * 60_000),
        lastOutboundAt: null,
        createdAt: new Date(base),
        messages: [msg(5), msg(4), msg(3), msg(2), msg(1)],
      },
    ]);

    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    const res = await GET(authedGet("phone=%2B14045550100"));
    const body = await res!.json();

    // Per-thread message take is enforced at the query level.
    expect(mockFindMany.mock.calls[0]![0].select.messages.take).toBe(5);
    expect(mockFindMany.mock.calls[0]![0].take).toBe(3);

    expect(body.threads).toHaveLength(1);
    const thread = body.threads[0];
    expect(thread.id).toBe("conv-1");
    expect(thread.messages).toHaveLength(5);
    // Reversed to chronological order for display.
    expect(thread.messages.map((m: { id: string }) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
    ]);
    expect(thread.messages[0].snippet).toBe("message 1");
    // lastMessageAt is the newest message timestamp.
    expect(thread.lastMessageAt).toBe(new Date(base + 5 * 60_000).toISOString());
  });

  it("truncates long bodies to 200 chars", async () => {
    const long = "x".repeat(500);
    mockFindMany.mockResolvedValueOnce([
      {
        id: "conv-1",
        mode: "homeowner_dm",
        lastInboundAt: null,
        lastOutboundAt: null,
        createdAt: new Date("2026-06-01T00:00:00Z"),
        messages: [
          {
            id: "m1",
            direction: "inbound",
            channel: "sms",
            body: long,
            bodyText: null,
            status: "received",
            createdAt: new Date("2026-06-01T00:00:00Z"),
          },
        ],
      },
    ]);
    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    const res = await GET(authedGet("phone=%2B14045550100"));
    const body = await res!.json();
    expect(body.threads[0].messages[0].snippet).toHaveLength(200);
  });

  it("returns empty threads (200) when the query throws", async () => {
    mockFindMany.mockRejectedValueOnce(new Error("db down"));
    const { GET } = await import(
      "@/app/api/inbox/customers/threads/route"
    );
    const res = await GET(authedGet("phone=%2B14045550100"));
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ threads: [] });
  });
});
