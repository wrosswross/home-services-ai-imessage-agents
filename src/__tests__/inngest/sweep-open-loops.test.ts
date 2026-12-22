import { describe, it, expect, vi, beforeEach } from "vitest";

const mockTaskFindMany = vi.hoisted(() => vi.fn());
const mockCommitmentFindMany = vi.hoisted(() => vi.fn());
const mockPrefsFindUnique = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockEventFindMany = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockReserveProvider = vi.hoisted(() => vi.fn());
const mockQueueConfirmations = vi.hoisted(() => vi.fn());
const mockIsWithinHours = vi.hoisted(() => vi.fn());
const mockIsEnabled = vi.hoisted(() => vi.fn());
const mockDismissStale = vi.hoisted(() => vi.fn());
const mockRouteNotices = vi.hoisted(() => vi.fn(async () => ({ sent: 0, failed: 0 })));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: { findMany: mockTaskFindMany },
    commitment: { findMany: mockCommitmentFindMany },
    providerPreferences: { findUnique: mockPrefsFindUnique },
    actor: { findFirst: mockActorFindFirst },
    conversation: { findFirst: mockConversationFindFirst },
    conversationEvent: { findMany: mockEventFindMany, create: mockEventCreate },
    $queryRaw: mockQueryRaw,
  },
}));
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider: mockNotifyProvider }));
vi.mock("@/lib/delivery/proactive-sms-budget", () => ({
  isWithinProactiveSendHours: mockIsWithinHours,
  reserveProviderProactiveSms: mockReserveProvider,
}));
vi.mock("@/lib/scheduling/appointment-confirmation", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/scheduling/appointment-confirmation")
  >();
  return {
    ...actual,
    queueAppointmentConfirmationsForTenant: mockQueueConfirmations,
  };
});
vi.mock("@/lib/provider/provider-preferences", () => ({
  isNeedsYouSmsNudgesEnabled: (...args: unknown[]) => mockIsEnabled(...args),
}));
const mockLinkNudges = vi.hoisted(() => vi.fn());
vi.mock("@/lib/route-moves/send-route-notices", () => ({ sendDueRouteNotices: mockRouteNotices }));
vi.mock("@/lib/growth/link-check-nudges", () => ({
  isLinkCheckSlot: (now: Date) => now.getUTCHours() === 18 && now.getUTCMinutes() < 30,
  runLinkCheckNudges: mockLinkNudges,
}));
const mockRenewalTexts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/renewals/send-renewal-texts", () => ({
  sendDueRenewalTexts: mockRenewalTexts,
}));
const mockPendingLeadAds = vi.hoisted(() => vi.fn(async () => [] as string[]));
const mockSendLeadAds = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/inbox/lead-ads-events", () => ({
  LEAD_ADS_DISCONNECTED_KIND: "lead_ads_disconnected",
  findPendingLeadAdsTexts: mockPendingLeadAds,
  sendPendingLeadAdsText: mockSendLeadAds,
}));
const mockLeadTenants = vi.hoisted(() => vi.fn());
const mockLeadFollowUps = vi.hoisted(() => vi.fn());
vi.mock("@/lib/leads/lead-nudges", () => ({
  findLeadFollowUpTenants: mockLeadTenants,
  runLeadFollowUpsForTenant: mockLeadFollowUps,
}));
vi.mock("@/lib/inbox/dismiss-stale-callback-tasks", () => ({
  dismissStaleIgnoredCallbackTasks: mockDismissStale,
}));
const mockClassified = vi.hoisted(() => vi.fn());
const mockClosePassedTestLeads = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inbox/needs-you-freshness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/needs-you-freshness")>()),
  loadClassifiedNeedsYouTasks: mockClassified,
}));
vi.mock("@/lib/inbox/close-passed-test-leads", () => ({
  closePassedTestLeadTasks: mockClosePassedTestLeads,
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: (
      opts: { id: string },
      trigger: unknown,
      handler: (args: unknown) => unknown,
    ) => Object.assign((args: unknown) => handler(args), { opts, trigger, fn: handler }),
  },
}));

import { Prisma } from "@prisma/client";

import {
  SWEEP_BATCH_SIZE,
  findSweepTenantIds,
  runDailyCleanup,
  runSweepOpenLoops,
} from "@/inngest/functions/sweep-open-loops";
import { CONFIRMATION_WINDOW_END_HOURS } from "@/lib/scheduling/appointment-confirmation";

function runSweep(now?: Date) {
  return runSweepOpenLoops({
    now,
    step: { run: (_n: string, fn: () => unknown) => fn() },
  });
}

function task(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "task-1",
    tenantId: "tenant-1",
    title: "Send A homeowner a quote",
    subjectActorId: null,
    referencedConversationId: "conv-1",
    metadata: {},
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(new Date("2026-08-01T16:00:00.000Z"));
  mockIsWithinHours.mockResolvedValue(true);
  mockIsEnabled.mockReturnValue(true);
  mockReserveProvider.mockResolvedValue(true);
  mockQueueConfirmations.mockResolvedValue(0);
  mockDismissStale.mockResolvedValue(0);
  mockClassified.mockResolvedValue([]);
  mockClosePassedTestLeads.mockResolvedValue(0);
  mockQueryRaw.mockResolvedValue([]);
  mockRenewalTexts.mockResolvedValue({ asks: 0, reminders: 0, failed: 0 });
  mockPrefsFindUnique.mockResolvedValue({
    channelPolicy: { sms: { needsYouNudges: true } },
    quietHoursTimezone: "America/New_York",
  });
  mockTaskFindMany.mockResolvedValue([task()]);
  mockCommitmentFindMany.mockResolvedValue([]);
  mockEventFindMany.mockResolvedValue([]);
  mockConversationFindFirst.mockResolvedValue({ id: "provider-dm-1" });
  mockEventCreate.mockResolvedValue({ id: "evt-1" });
  mockNotifyProvider.mockResolvedValue({ ok: true });
  mockLeadTenants.mockResolvedValue([]);
  mockLeadFollowUps.mockResolvedValue({ nudged: 0, askedOwner: 0, skipped: 0 });
});

describe("sweepOpenLoops lead follow-ups", () => {
  it("leaves lead went quiet items out of the owner's text digest", async () => {
    await runSweep();
    const digestQuery = mockTaskFindMany.mock.calls.find(
      (call) => (call[0] as { where?: { tenantId?: string } }).where?.tenantId === "tenant-1",
    );
    expect(digestQuery?.[0].where.kind).toEqual({
      notIn: ["lead_gone_quiet", "quickbooks_sync"],
    });
  });

  it("sends a Meta lead ads stopped text that waited for daytime hours", async () => {
    mockPendingLeadAds.mockResolvedValueOnce(["task-ads"]);
    await runSweep();
    expect(mockSendLeadAds).toHaveBeenCalledWith("tenant-1", "task-ads");
  });

  it("runs the quote nudges for tenants with open leads", async () => {
    mockTaskFindMany.mockResolvedValueOnce([]).mockResolvedValue([]);
    mockLeadTenants.mockResolvedValue(["tenant-leads"]);
    mockLeadFollowUps.mockResolvedValue({ nudged: 2, askedOwner: 1, skipped: 0 });
    const result = await runSweep();
    expect(mockLeadFollowUps).toHaveBeenCalledWith("tenant-leads", expect.any(Date));
    expect(result).toMatchObject({ leadNudges: 2, leadsGoneQuiet: 1 });
  });
});

describe("sweepOpenLoops daily digest", () => {
  it("sends one digest for a stale open task", async () => {
    await runSweep();

    expect(mockNotifyProvider).toHaveBeenCalledTimes(1);
    expect(mockNotifyProvider.mock.calls[0][0].message).toContain("Waiting on you (1):");
    expect(mockNotifyProvider.mock.calls[0][0].message).toContain("Send A homeowner a quote");
    expect(mockNotifyProvider.mock.calls[0][0].message).not.toContain("Still open in your inbox");
  });

  it("skips SMS when the provider has not opted in", async () => {
    mockIsEnabled.mockReturnValue(false);
    mockQueryRaw.mockResolvedValueOnce([{ tenant_id: "tenant-1" }]);

    await runSweep();

    expect(mockNotifyProvider).not.toHaveBeenCalled();
    expect(mockQueueConfirmations).toHaveBeenCalled();
  });

  it("sends one digest even when many tasks are open", async () => {
    mockTaskFindMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) =>
        task({
          id: `task-${i}`,
          title: `New quote request from Customer ${i}`,
          referencedConversationId: `conv-${i}`,
        }),
      ),
    );

    await runSweep();

    expect(mockNotifyProvider).toHaveBeenCalledTimes(1);
    expect(mockNotifyProvider.mock.calls[0][0].message).toContain("Waiting on you (10):");
  });

  it("folds overdue commitments into the same digest", async () => {
    mockTaskFindMany.mockResolvedValue([]);
    mockCommitmentFindMany.mockResolvedValue([
      {
        id: "c-1",
        tenantId: "tenant-1",
        content: "call Georgia back",
        conversationId: "conv-1",
      },
    ]);

    await runSweep();

    expect(mockNotifyProvider).toHaveBeenCalledTimes(1);
    expect(mockNotifyProvider.mock.calls[0][0].message).toContain("call Georgia back");
  });

  it("does not send a second digest the same day", async () => {
    mockEventFindMany.mockResolvedValue([
      {
        metadata: { kind: "needs_you_sms_digest", dayKey: "2026-08-01" },
      },
    ]);

    await runSweep();

    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("does not send when the budget slot cannot be reserved", async () => {
    mockReserveProvider.mockResolvedValue(false);

    await runSweep();

    expect(mockNotifyProvider).not.toHaveBeenCalled();
    expect(mockEventCreate).not.toHaveBeenCalled();
  });

  it("reserves the digest event before sending", async () => {
    await runSweep();

    const budgetOrder = mockReserveProvider.mock.invocationCallOrder[0];
    const reserveOrder = mockEventCreate.mock.invocationCallOrder[0];
    const sendOrder = mockNotifyProvider.mock.invocationCallOrder[0];
    expect(budgetOrder).toBeLessThan(reserveOrder);
    expect(reserveOrder).toBeLessThan(sendOrder);
  });

  it("queries only tasks inside the 7-day digest window", async () => {
    await runSweep();

    const digestCall = mockTaskFindMany.mock.calls.find((call) => {
      const where = call[0]?.where as { createdAt?: { gte?: Date; lt?: Date } } | undefined;
      return Boolean(where?.createdAt?.gte && where.createdAt.lt);
    });
    expect(digestCall).toBeTruthy();
    expect(
      (digestCall?.[0] as { where: { status: { in: string[] } } }).where.status,
    ).toEqual({ in: ["open", "processing"] });
    const createdAt = (
      digestCall?.[0] as { where: { createdAt: { gte: Date; lt: Date } } }
    ).where.createdAt;
    const windowMs = createdAt.lt.getTime() - createdAt.gte.getTime();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const fourHoursMs = 4 * 60 * 60 * 1000;
    expect(windowMs).toBe(sevenDaysMs - fourHoursMs);
  });

  it("substitutes a known name for the anonymous placeholder", async () => {
    mockTaskFindMany.mockResolvedValue([task({ subjectActorId: "actor-9" })]);
    mockActorFindFirst.mockResolvedValue({ firstName: "Georgia", lastName: "Whitfield" });

    await runSweep();

    expect(mockNotifyProvider.mock.calls[0][0].message).toContain("quote for Georgia");
  });

  it("queues T-24h appointment confirmations per tenant with the same now", async () => {
    mockQueueConfirmations.mockResolvedValue(1);
    mockQueryRaw.mockResolvedValueOnce([{ tenant_id: "tenant-1" }]);
    const now = new Date("2026-08-01T16:00:00.000Z");
    await runSweep(now);
    expect(mockQueueConfirmations).toHaveBeenCalledWith("tenant-1", now);
  });

  it("dismisses stale ignored callbacks in the daily clean-up, even when SMS is off", async () => {
    mockIsEnabled.mockReturnValue(false);
    mockDismissStale.mockResolvedValue(2);

    const result = await runDailyCleanup();

    expect(mockDismissStale).toHaveBeenCalledWith("tenant-1");
    expect(result).toEqual(expect.objectContaining({ staleDismissed: 2 }));
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("leaves the clean-ups out of the hourly sweep", async () => {
    await runSweep();
    expect(mockDismissStale).not.toHaveBeenCalled();
    expect(mockClosePassedTestLeads).not.toHaveBeenCalled();
  });
});

describe("runSweepOpenLoops link check nudges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTaskFindMany.mockResolvedValue([]);
    mockCommitmentFindMany.mockResolvedValue([]);
    mockQueryRaw.mockResolvedValue([]);
    mockLinkNudges.mockResolvedValue({ due: 3, sent: 2, failed: 0 });
    mockRenewalTexts.mockResolvedValue({ asks: 2, reminders: 1, failed: 0 });
  });

  it("sends plan renewal asks and reminders that came due on every run", async () => {
    const now = new Date("2026-12-01T15:00:00Z");
    const result = await runSweep(now);
    expect(mockRenewalTexts).toHaveBeenCalledWith(expect.objectContaining({ now }));
    expect(result.renewalTexts).toBe(3);
  });

  it("runs the link check pass in the 18:00 UTC sweep only", async () => {
    const atSlot = await runSweep(new Date("2026-11-19T18:00:00Z"));
    expect(mockLinkNudges).toHaveBeenCalledTimes(1);
    expect(atSlot.linkCheckNudges).toBe(2);

    const later = await runSweep(new Date("2026-11-19T18:30:00Z"));
    expect(mockLinkNudges).toHaveBeenCalledTimes(1);
    expect(later.linkCheckNudges).toBe(0);
  });
});

describe("runSweepOpenLoops weekly route texts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTaskFindMany.mockResolvedValue([]);
    mockCommitmentFindMany.mockResolvedValue([]);
    mockQueryRaw.mockResolvedValue([]);
    mockLinkNudges.mockResolvedValue({ due: 0, sent: 0, failed: 0 });
  });

  it("sends the day-ahead texts that came due on every run", async () => {
    mockRouteNotices.mockResolvedValueOnce({ sent: 3, failed: 0 });
    const now = new Date("2027-02-28T22:00:00Z");
    const result = await runSweep(now);
    expect(mockRouteNotices).toHaveBeenCalledWith(expect.objectContaining({ now }));
    expect(result.routeNotices).toBe(3);
  });
});

const BOOKING_TENANT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const BOOKING_AT = new Date("2026-08-12T15:00:00.000Z");

function isoWindowFromSql(query: Prisma.Sql): { startMs: number; endMs: number } {
  const isoParams = query.values.filter(
    (v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)),
  );
  const [startStr, endStr] = isoParams.slice(-2);
  return {
    startMs: new Date(startStr!).getTime(),
    endMs: new Date(endStr!).getTime(),
  };
}

async function filterBookingTenants(query: Prisma.Sql) {
  const { startMs, endMs } = isoWindowFromSql(query);
  const t = BOOKING_AT.getTime();
  if (t >= startMs && t < endMs) {
    return [{ tenant_id: BOOKING_TENANT }];
  }
  return [];
}

describe("sweep tenant confirmation discovery", () => {
  // bookings.scheduled_at is wall-clock, so discovery uses a zone-agnostic
  // superset (up to UTC+14 ahead). Each tenant's real window is applied in
  // queueAppointmentConfirmationsForTenant with its own timezone.
  const DISCOVERY_LEAD_MS =
    (CONFIRMATION_WINDOW_END_HOURS + 14) * 60 * 60 * 1000;

  beforeEach(() => {
    mockTaskFindMany.mockResolvedValue([]);
    mockCommitmentFindMany.mockResolvedValue([]);
    mockQueryRaw.mockImplementation(filterBookingTenants);
  });

  it("finds no booking tenant just before the widest wall-clock window opens", async () => {
    const justBefore = new Date(
      BOOKING_AT.getTime() - DISCOVERY_LEAD_MS,
    );

    const tenantIds = await findSweepTenantIds(justBefore);

    expect(tenantIds).toEqual([]);
    expect(mockCommitmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ dueAt: { lt: justBefore } }),
      }),
    );
  });

  it("finds the booking tenant just after the window opens", async () => {
    const justAfter = new Date(
      BOOKING_AT.getTime() - DISCOVERY_LEAD_MS + 1,
    );

    const tenantIds = await findSweepTenantIds(justAfter);

    expect(tenantIds).toEqual([BOOKING_TENANT]);
  });

  it("does not queue just before the window, then queues once just after", async () => {
    const justBefore = new Date(
      BOOKING_AT.getTime() - DISCOVERY_LEAD_MS,
    );
    const justAfter = new Date(justBefore.getTime() + 1);
    mockQueueConfirmations.mockResolvedValue(1);

    const before = await runSweep(justBefore);
    expect(before.confirmationsQueued).toBe(0);
    expect(mockQueueConfirmations).not.toHaveBeenCalled();

    const after = await runSweep(justAfter);
    expect(after.confirmationsQueued).toBe(1);
    expect(mockQueueConfirmations).toHaveBeenCalledTimes(1);
    expect(mockQueueConfirmations).toHaveBeenCalledWith(BOOKING_TENANT, justAfter);

    mockQueueConfirmations.mockResolvedValue(0);
    const repeat = await runSweep(justAfter);
    expect(repeat.confirmationsQueued).toBe(0);
    expect(mockQueueConfirmations).toHaveBeenCalledTimes(2);
    expect(mockQueueConfirmations).toHaveBeenNthCalledWith(2, BOOKING_TENANT, justAfter);
  });
});

describe("sweepOpenLoops staleness", () => {
  it("leaves stale items and test leads out of the owner's text digest", async () => {
    mockTaskFindMany.mockResolvedValue([
      task({ id: "task-fresh", title: "New quote request from Real Customer" }),
      task({ id: "task-stale", title: "New message from Old Lead" }),
      task({ id: "task-test", title: "New message from Walter (Test)" }),
    ]);
    mockClassified.mockResolvedValue([
      { id: "task-fresh", stale: false, isTest: false },
      { id: "task-stale", stale: true, isTest: false },
      { id: "task-test", stale: false, isTest: true },
    ]);

    await runSweep();

    const message = mockNotifyProvider.mock.calls[0][0].message as string;
    expect(message).toContain("Waiting on you (1):");
    expect(message).toContain("Real");
    expect(message).not.toContain("Old");
    expect(message).not.toContain("Walter");
  });

  it("leaves out overdue promises on a test lead's or stale lead's thread", async () => {
    mockTaskFindMany.mockResolvedValue([]);
    mockClassified.mockResolvedValue([
      { id: "task-test", stale: false, isTest: true, referencedConversationId: "conv-test" },
      { id: "task-real", stale: false, isTest: false, referencedConversationId: "conv-real" },
    ]);
    mockCommitmentFindMany.mockResolvedValue([
      { id: "c1", content: "Text Walter to confirm the requested time", conversationId: "conv-test" },
      { id: "c2", content: "Send Dana the quote", conversationId: "conv-real" },
    ]);

    await runSweep();

    const message = mockNotifyProvider.mock.calls[0][0].message as string;
    expect(message).toContain("Dana");
    expect(message).not.toContain("Walter");
  });

  it("sends nothing when every open item is stale", async () => {
    mockClassified.mockResolvedValue([{ id: "task-1", stale: true, isTest: false }]);

    await runSweep();

    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("closes passed test leads per tenant without texting", async () => {
    mockIsEnabled.mockReturnValue(false);
    mockClosePassedTestLeads.mockResolvedValue(1);

    const result = await runDailyCleanup();

    expect(mockClosePassedTestLeads).toHaveBeenCalledWith("tenant-1", expect.any(Date));
    expect(result.testLeadsClosed).toBe(1);
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });
});

describe("sweep cost follows due work, not accounts", () => {
  function recordingStep() {
    const names: string[] = [];
    return {
      names,
      step: {
        run: (name: string, fn: () => unknown) => {
          names.push(name);
          return fn();
        },
      },
    };
  }

  it("runs one step per batch of accounts, not one per account per chore", async () => {
    const tenants = Array.from({ length: SWEEP_BATCH_SIZE + 5 }, (_, i) => ({
      ...task({ id: `task-${i}` }),
      tenantId: `tenant-${i}`,
    }));
    mockTaskFindMany.mockResolvedValue(tenants);
    mockQueryRaw.mockResolvedValueOnce(tenants.map((t) => ({ tenant_id: t.tenantId })));
    const { names, step } = recordingStep();

    await runSweepOpenLoops({ now: new Date("2026-08-01T16:00:00.000Z"), step });

    expect(names.filter((n) => n.startsWith("confirmations-"))).toEqual([
      "confirmations-batch-0",
      "confirmations-batch-1",
    ]);
    expect(names.filter((n) => n.startsWith("digests-"))).toEqual([
      "digests-batch-0",
      "digests-batch-1",
    ]);
    expect(mockQueueConfirmations).toHaveBeenCalledTimes(SWEEP_BATCH_SIZE + 5);
  });

  it("runs no account steps when nothing is due", async () => {
    mockTaskFindMany.mockResolvedValue([]);
    const { names, step } = recordingStep();

    await runSweepOpenLoops({ now: new Date("2026-08-01T16:00:00.000Z"), step });

    expect(names.filter((n) => n.includes("-batch-"))).toEqual([]);
  });

  it("keeps going when one account fails", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ tenant_id: "tenant-a" }, { tenant_id: "tenant-b" }]);
    mockQueueConfirmations
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(1);

    const result = await runSweep(new Date("2026-08-01T16:00:00.000Z"));

    expect(mockQueueConfirmations).toHaveBeenCalledWith("tenant-b", expect.any(Date));
    expect(result.confirmationsQueued).toBe(1);
  });
});
