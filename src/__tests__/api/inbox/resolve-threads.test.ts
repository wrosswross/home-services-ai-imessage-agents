import { describe, it, expect, vi, beforeEach } from "vitest";

// POST /api/inbox/threads/resolve: batch phone -> comms conversationId lookup.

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

function authedPost(body: unknown) {
  return new Request("http://localhost/api/inbox/threads/resolve", {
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
});

describe("POST /api/inbox/threads/resolve", () => {
  it("rejects an unauthenticated request", async () => {
    const { POST } = await import("@/app/api/inbox/threads/resolve/route");
    const res = await POST(
      new Request("http://localhost/api/inbox/threads/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phones: [] }),
      }),
    );
    expect(res!.status).toBe(401);
  });

  it("returns 400 on an invalid body", async () => {
    const { POST } = await import("@/app/api/inbox/threads/resolve/route");
    const res = await POST(authedPost({ phones: "nope" }));
    expect(res!.status).toBe(400);
  });

  it("maps each E.164 phone to the newest matching conversation id", async () => {
    mockFindMany.mockResolvedValueOnce([
      {
        id: "conv-newest",
        participants: [{ phoneE164: "+14045550100" }],
      },
      {
        id: "conv-older",
        // duplicate phone should NOT overwrite the first (newest) hit
        participants: [{ phoneE164: "+14045550100" }, { phoneE164: "+14045550200" }],
      },
    ]);

    const { POST } = await import("@/app/api/inbox/threads/resolve/route");
    const res = await POST(
      authedPost({ phones: ["404-555-0100", "+14045550200", "garbage"] }),
    );

    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.resolved).toEqual({
      "+14045550100": "conv-newest",
      "+14045550200": "conv-older",
    });

    // Only valid, de-duped E.164 numbers are queried.
    const where = mockFindMany.mock.calls[0]![0].where;
    expect(where.tenantId).toBe(TENANT_ID);
    expect(where.mode).toBe("homeowner_dm");
  });

  it("returns an empty map (200) when the query throws", async () => {
    mockFindMany.mockRejectedValueOnce(new Error("db down"));
    const { POST } = await import("@/app/api/inbox/threads/resolve/route");
    const res = await POST(authedPost({ phones: ["+14045550100"] }));
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ resolved: {} });
  });
});
