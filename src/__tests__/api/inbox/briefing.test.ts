import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/provider/digest-data", () => ({
  getDailyDigestData: vi.fn(),
}));

vi.mock("@/lib/inbox/needs-you", () => ({
  loadReferencedThread: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findMany: vi.fn(),
    },
    inboxTask: {
      findMany: vi.fn(),
    },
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

import { getDailyDigestData } from "@/lib/provider/digest-data";
import { loadReferencedThread } from "@/lib/inbox/needs-you";
import { prisma } from "@/lib/prisma";
import { getInboxBriefing } from "@/lib/inbox/briefing";
import { GET } from "@/app/api/inbox/briefing/route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

type TaskFixture = {
  id: string;
  kind: string;
  createdAt: Date;
  metadata?: Record<string, unknown>;
  events?: Array<{ kind: string; createdAt: Date; metadata?: Record<string, unknown> }>;
};

function taskRow(t: TaskFixture) {
  return {
    status: "open",
    title: "New message",
    preview: "Hi",
    referencedConversationId: "22222222-2222-4222-8222-222222222222",
    subjectActorId: null,
    metadata: {},
    events: [],
    ...t,
  };
}

function mockOpenTasks(tasks: TaskFixture[]) {
  vi.mocked(prisma.inboxTask.findMany).mockResolvedValueOnce(tasks.map(taskRow) as never);
}

const EMPTY_DIGEST = {
  todaysJobs: [],
  pendingQuotes: [],
  overdueInvoices: [],
  newMessageCount: 0,
  newMessagePreviews: [],
  upcomingJobsCount: 0,
  lifetimeJobsCompleted: 0,
  bookingUrl: null,
};

function authedRequest() {
  return new Request("http://localhost/api/inbox/briefing", {
    headers: { "X-Village-Tenant-Id": TENANT_ID },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Later calls (the test-lead thread lookup) find nothing unless a test says so.
  vi.mocked(prisma.inboxTask.findMany).mockResolvedValue([]);
});

describe("getInboxBriefing", () => {
  it("returns empty fixtures and coaching prompt when schedule is empty", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce({
      todaysJobs: [],
      pendingQuotes: [],
      overdueInvoices: [],
      newMessageCount: 0,
      newMessagePreviews: [],
      upcomingJobsCount: 0,
      lifetimeJobsCompleted: 3,
      bookingUrl: null,
    });
    mockOpenTasks([]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const briefing = await getInboxBriefing(TENANT_ID, new Date("2026-07-12T14:00:00.000Z"));

    expect(briefing.todaysJobsCount).toBe(0);
    expect(briefing.todaysJobs).toEqual([]);
    expect(briefing.upcomingJobsCount).toBe(0);
    expect(briefing.openNeedsYouCount).toBe(0);
    expect(briefing.unreadCustomerThreadCount).toBe(0);
    expect(briefing.suggestedPrompt).toContain("calendar is empty");
    expect(briefing.suggestedPrompt).toContain("Nextdoor");
  });

  it("returns job snippet, needs-you count, and unread threads", async () => {
    const scheduledAt = new Date("2026-07-12T15:00:00.000Z");
    vi.mocked(getDailyDigestData).mockResolvedValueOnce({
      todaysJobs: [
        {
          scheduledAt,
          serviceName: "Lawn care",
          customerName: "Sarah Chen",
          address: "12 Oak St, Austin, TX",
          status: "confirmed",
        },
        {
          scheduledAt: new Date("2026-07-12T18:00:00.000Z"),
          serviceName: "Gutters",
          customerName: "Mike Hollis",
          address: "9 Pine Ave",
          status: "confirmed",
        },
        {
          scheduledAt: new Date("2026-07-12T20:00:00.000Z"),
          serviceName: "Pressure wash",
          customerName: "Ada Lovelace",
          address: "1 Byte Ln",
          status: "confirmed",
        },
        {
          scheduledAt: new Date("2026-07-12T22:00:00.000Z"),
          serviceName: "Extra",
          customerName: "Should Truncate",
          address: "2 Hide St",
          status: "confirmed",
        },
      ],
      pendingQuotes: [],
      overdueInvoices: [],
      newMessageCount: 2,
      newMessagePreviews: [],
      upcomingJobsCount: 1,
      lifetimeJobsCompleted: 40,
      bookingUrl: "https://village.example.com/s/demo",
    });
    mockOpenTasks([
      { id: "33333333-3333-4333-8333-333333333331", kind: "callback_requested", createdAt: new Date("2026-07-11T12:00:00.000Z"), metadata: { customerName: "Vale Patel" } },
      { id: "33333333-3333-4333-8333-333333333332", kind: "confirm_send", createdAt: new Date("2026-07-10T12:00:00.000Z") },
    ]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([
      {
        lastInboundAt: new Date("2026-07-12T12:00:00.000Z"),
        lastOutboundAt: new Date("2026-07-12T10:00:00.000Z"),
      },
      {
        lastInboundAt: new Date("2026-07-12T09:00:00.000Z"),
        lastOutboundAt: new Date("2026-07-12T11:00:00.000Z"),
      },
    ] as never);

    const briefing = await getInboxBriefing(TENANT_ID, new Date("2026-07-12T14:00:00.000Z"));

    expect(briefing.todaysJobsCount).toBe(4);
    expect(briefing.todaysJobs).toHaveLength(3);
    expect(briefing.todaysJobs[0]?.customerName).toBe("Sarah Chen");
    expect(briefing.upcomingJobsCount).toBe(1);
    expect(briefing.openNeedsYouCount).toBe(2);
    expect(briefing.unreadCustomerThreadCount).toBe(1);
    expect(briefing.suggestedPrompt).toContain("4 jobs");
    expect(briefing.suggestedPrompt).toContain("2 Needs You");
  });
});

describe("getInboxBriefing staleness", () => {
  const NOW = new Date("2026-12-01T15:00:00.000Z");
  const FARAH_VALE = "44444444-4444-4444-8444-444444444441";
  const ELLISON_TEST = "44444444-4444-4444-8444-444444444442";
  const CARLOS_DRAFT = "44444444-4444-4444-8444-444444444443";

  it("leaves Farah's Jul 16 lead out of the count", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce(EMPTY_DIGEST);
    mockOpenTasks([
      {
        id: FARAH_VALE,
        kind: "callback_requested",
        createdAt: new Date("2026-07-16T17:59:38.481Z"),
        metadata: { trigger: "storefront_lead", customerName: "Vale Patel" },
        events: [
          { kind: "provider_request", createdAt: new Date("2026-07-16T19:19:19.024Z") },
          { kind: "sweeper_nudge", createdAt: new Date("2026-08-17T23:31:01.694Z") },
        ],
      },
    ]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const briefing = await getInboxBriefing(TENANT_ID, NOW);

    expect(briefing.openNeedsYouCount).toBe(0);
    expect(briefing.staleNeedsYouCount).toBe(1);
    expect(briefing.topNeedsYou).toBeNull();
  });

  it("leaves Ellison's Nov 24 test lead out once its requested time passed", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce(EMPTY_DIGEST);
    mockOpenTasks([
      {
        id: ELLISON_TEST,
        kind: "callback_requested",
        createdAt: new Date("2026-11-24T01:18:42.552Z"),
        metadata: {
          trigger: "storefront_lead",
          customerName: "Avery Hollis (Test Lead!)",
          requestedTime: { label: "Tuesday at 7 AM", startIso: "2026-11-24T07:00:00-06:00" },
        },
        events: [
          { kind: "external_outcome", createdAt: new Date("2026-11-24T01:18:46.774Z"), metadata: { source: "instant_quote_time_pick", startIso: "2026-11-24T07:00:00-06:00" } },
          { kind: "provider_request", createdAt: new Date("2026-11-30T19:01:59.875Z") },
        ],
      },
    ]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const briefing = await getInboxBriefing(TENANT_ID, NOW);

    expect(briefing.openNeedsYouCount).toBe(0);
  });

  it("keeps Carlos's unsent invoice draft counted however old, and names it", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce(EMPTY_DIGEST);
    mockOpenTasks([
      { id: CARLOS_DRAFT, kind: "confirm_send", createdAt: new Date("2026-11-19T13:37:07.693Z") },
      {
        id: FARAH_VALE,
        kind: "callback_requested",
        createdAt: new Date("2026-07-16T17:59:38.481Z"),
        metadata: { customerName: "Vale Patel" },
      },
    ]);
    vi.mocked(loadReferencedThread).mockResolvedValueOnce({
      id: "22222222-2222-4222-8222-222222222222",
      customerActorId: null,
      contactDisplayName: "Carlos Garcia",
      channel: "sms",
    });
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const briefing = await getInboxBriefing(TENANT_ID, NOW);

    expect(briefing.openNeedsYouCount).toBe(1);
    expect(briefing.topNeedsYou).toEqual({
      taskId: CARLOS_DRAFT,
      kind: "confirm_send",
      customerName: "Carlos Garcia",
      createdAt: "2026-11-19T13:37:07.693Z",
    });
  });

  it("does not count a fresh test lead", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce(EMPTY_DIGEST);
    mockOpenTasks([
      {
        id: ELLISON_TEST,
        kind: "callback_requested",
        createdAt: new Date("2026-11-30T12:00:00.000Z"),
        metadata: { isTest: true, customerName: "Walter (Test)" },
      },
    ]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const briefing = await getInboxBriefing(TENANT_ID, NOW);

    expect(briefing.openNeedsYouCount).toBe(0);
    expect(briefing.staleNeedsYouCount).toBe(1);
  });

  it("leaves a test lead's unread thread out of the count", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce(EMPTY_DIGEST);
    mockOpenTasks([]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([
      { id: "conv-real", lastInboundAt: new Date("2026-11-30T12:00:00.000Z"), lastOutboundAt: null },
      { id: "conv-test", lastInboundAt: new Date("2026-11-30T13:00:00.000Z"), lastOutboundAt: null },
    ] as never);
    vi.mocked(prisma.inboxTask.findMany).mockResolvedValueOnce([
      { referencedConversationId: "conv-test" },
    ] as never);

    const briefing = await getInboxBriefing(TENANT_ID, NOW);

    expect(briefing.unreadCustomerThreadCount).toBe(1);
  });

  it("only asks for unread threads with a text in the last 14 days", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce(EMPTY_DIGEST);
    mockOpenTasks([]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    await getInboxBriefing(TENANT_ID, NOW);

    const where = vi.mocked(prisma.conversation.findMany).mock.calls[0]?.[0]?.where as {
      lastInboundAt: { gte: Date };
    };
    expect(where.lastInboundAt.gte.toISOString()).toBe("2026-11-17T15:00:00.000Z");
  });
});

describe("GET /api/inbox/briefing", () => {
  it("returns a parsed briefing payload for an authenticated tenant", async () => {
    vi.mocked(getDailyDigestData).mockResolvedValueOnce({
      todaysJobs: [],
      pendingQuotes: [],
      overdueInvoices: [],
      newMessageCount: 0,
      newMessagePreviews: [],
      upcomingJobsCount: 0,
      lifetimeJobsCompleted: 0,
      bookingUrl: null,
    });
    mockOpenTasks([]);
    vi.mocked(prisma.conversation.findMany).mockResolvedValueOnce([]);

    const res = await GET(authedRequest());
    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body).toMatchObject({
      todaysJobsCount: 0,
      todaysJobs: [],
      upcomingJobsCount: 0,
      openNeedsYouCount: 0,
      unreadCustomerThreadCount: 0,
    });
    expect(typeof body.suggestedPrompt).toBe("string");
    expect(body.suggestedPrompt).toContain("Nextdoor");
  });

  it("rejects unauthenticated requests", async () => {
    const res = await GET(new Request("http://localhost/api/inbox/briefing"));
    expect(res).toBeDefined();
    expect(res!.status).toBeGreaterThanOrEqual(401);
  });
});
