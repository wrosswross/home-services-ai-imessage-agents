import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/inbox/ensure-provider-thread", () => ({
  ensureProviderThread: vi.fn(async () => "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // listNeedsYouRows resolves any drafted quote/invoice for the task via
    // raw SQL (lookupDocumentByToken / lookupLatestDraftDocumentForCustomer).
    // Default to no rows so tasks surface without an attached draft document.
    $queryRaw: vi.fn(async () => []),
    conversation: {
      count: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    inboxTask: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    actor: {
      findFirst: vi.fn(),
    },
    message: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
    messageAttachment: {
      findFirst: vi.fn(),
    },
    conversationContext: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    conversationParticipant: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/lib/channels/agentmail/resolve-attachment", () => ({
  resolveAttachmentUrl: vi.fn(async (url: string) => `https://files.example/${encodeURIComponent(url)}`),
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    send: vi.fn(async () => ({ ids: ["evt-1"] })),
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

function authedRequest(path: string) {
  return new Request(`http://localhost${path}`, {
    headers: { "X-Village-Tenant-Id": TENANT_ID },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("inbox API routes", () => {
  it("GET /api/inbox/summary returns tab counts", async () => {
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.inboxTask.findMany).mockResolvedValueOnce([]);
    vi.mocked(prisma.conversation.count)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(1);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const { GET } = await import("@/app/api/inbox/summary/route");
    const res = await GET(authedRequest("/api/inbox/summary"));
    expect(res).toBeDefined();
    const body = await res!.json();

    expect(res!.status).toBe(200);
    expect(body).toEqual({
      needsYouCount: 0,
      customersCount: 3,
      crewCount: 1,
      unreadCustomerThreadCount: 0,
    });
    // The tab count uses the same staleness rule as every other surface.
    expect(vi.mocked(prisma.inboxTask.findMany)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT_ID, status: { in: ["open", "processing"] } },
      }),
    );
  });

  it("GET /api/inbox/needs-you returns open inbox tasks", async () => {
    const { prisma } = await import("@/lib/prisma");
    const sentAt = new Date(Date.now() - 60 * 60 * 1000);

    vi.mocked(prisma.inboxTask.findMany).mockResolvedValueOnce([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        tenantId: TENANT_ID,
        kind: "quote_requested",
        status: "open",
        title: "Send Sarah Chen a quote",
        preview: "Gutter cleaning quote ready",
        referencedConversationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        subjectActorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        sourceConversationEventId: null,
        metadata: {},
        createdAt: sentAt,
        resolvedAt: null,
        resolvedByActorId: null,
        events: [],
      },
      {
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        tenantId: TENANT_ID,
        kind: "callback_requested",
        status: "open",
        title: "New message from Vale Patel",
        preview: "Car detailing, 2 cars",
        referencedConversationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        subjectActorId: null,
        sourceConversationEventId: null,
        metadata: {},
        createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        resolvedAt: null,
        resolvedByActorId: null,
        events: [],
      },
    ] as never);
    vi.mocked(prisma.inboxTask.findMany).mockResolvedValueOnce([]);

    vi.mocked(prisma.actor.findFirst).mockResolvedValueOnce({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      phoneE164: "+14045550100",
    } as never);

    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      primaryChannel: "email",
      mode: "homeowner_dm",
      participants: [
        {
          actorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          role: "homeowner",
          actor: {
            firstName: "Sarah",
            lastName: "Chen",
            phoneE164: null,
            email: "sarah@example.com",
            kind: "homeowner",
          },
        },
      ],
    } as never);

    const { GET } = await import("@/app/api/inbox/needs-you/route");
    const res = await GET(authedRequest("/api/inbox/needs-you"));
    expect(res).toBeDefined();
    const body = await res!.json();

    expect(res!.status).toBe(200);
    expect(body.items).toHaveLength(2);
    expect(body.items[0].title).toBe("Send Sarah Chen a quote");
    expect(body.items[0].status).toBe("open");
    expect(body.items[0].referencedThread.contactDisplayName).toBe("Sarah Chen");
    expect(body.items[0]).toMatchObject({ stale: false, staleReason: null, isTest: false });
    // Every open item comes back; the old one is flagged for the "Older" group.
    expect(body.items[1]).toMatchObject({
      title: "New message from Vale Patel",
      stale: true,
      staleReason: "older_than_14_days",
    });
    // The oldest item is no longer the one to do first once it is stale.
    expect(body.recommendedItemId).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(body.recentCompletions).toEqual([]);
  });

  it("GET /api/inbox/threads validates tab param", async () => {
    const { GET } = await import("@/app/api/inbox/threads/route");
    const res = await GET(
      new Request("http://localhost/api/inbox/threads", {
        headers: { "X-Village-Tenant-Id": TENANT_ID },
      }),
    );
    expect(res).toBeDefined();

    expect(res!.status).toBe(400);
  });

  it("GET /api/inbox/threads/:id returns 404 for unknown thread", async () => {
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce(null);

    const { GET } = await import("@/app/api/inbox/threads/[id]/route");
    const res = await GET(authedRequest("/api/inbox/threads/unknown"), {
      params: Promise.resolve({
        id: "33333333-3333-4333-8333-333333333333",
      }),
    });
    expect(res).toBeDefined();

    expect(res!.status).toBe(404);
  });

  it("GET /api/inbox/attachments/:id returns 404 when missing", async () => {
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.messageAttachment.findFirst).mockResolvedValueOnce(null);

    const { GET } = await import("@/app/api/inbox/attachments/[id]/route");
    const res = await GET(authedRequest("/api/inbox/attachments/missing"), {
      params: Promise.resolve({
        id: "44444444-4444-4444-8444-444444444444",
      }),
    });
    expect(res).toBeDefined();
    expect(res!.status).toBe(404);
  });

  it("PATCH /api/inbox/threads/:id/cc updates thread CC state", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { inngest } = await import("@/lib/inngest");
    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce({
      id: "33333333-3333-4333-8333-333333333333",
      primaryChannel: "email",
      mode: "homeowner_dm",
    } as never);
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValueOnce({
      collectedFacts: {},
    } as never);
    vi.mocked(prisma.conversationContext.upsert).mockResolvedValueOnce({} as never);

    const { PATCH } = await import("@/app/api/inbox/threads/[id]/cc/route");
    const res = await PATCH(
      new Request("http://localhost/api/inbox/threads/333/cc", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Village-Tenant-Id": TENANT_ID,
        },
        body: JSON.stringify({ ccProviderOnThread: true }),
      }),
      {
        params: Promise.resolve({
          id: "33333333-3333-4333-8333-333333333333",
        }),
      },
    );

    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.ccProviderOnThread).toBe(true);
    expect(body.handoffQueued).toBe(true);
    expect(inngest.send).toHaveBeenCalledWith({
      name: "comms/inbox.cc-handoff",
      data: {
        tenantId: TENANT_ID,
        threadId: "33333333-3333-4333-8333-333333333333",
      },
    });
  });

  it("rejects requests without tenant header in test", async () => {
    const { GET } = await import("@/app/api/inbox/summary/route");
    const res = await GET(new Request("http://localhost/api/inbox/summary"));
    expect(res).toBeDefined();

    expect(res!.status).toBe(401);
  });
});
