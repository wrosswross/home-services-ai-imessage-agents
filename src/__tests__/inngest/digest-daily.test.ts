import { beforeEach, describe, expect, it, vi } from "vitest";

const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockGetDailyDigestData = vi.hoisted(() => vi.fn());
const mockLoadLanguage = vi.hoisted(() => vi.fn());
const mockLoggerInfo = vi.hoisted(() => vi.fn());
const mockLoggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findMany: mockFindMany,
    },
    actor: { findFirst: mockActorFindFirst },
  },
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/provider/digest-data", () => ({
  getDailyDigestData: mockGetDailyDigestData,
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: mockLoadLanguage,
}));

vi.mock("@/lib/locale/digest-copy", () => ({
  buildDailyDigestSubject: () => "3 jobs today",
  buildDailyDigestBody: () => "body",
}));

vi.mock("@/lib/locale/digest-html", () => ({
  buildDailyDigestHtml: () => "<p>html</p>",
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: mockLoggerWarn, error: vi.fn(), info: mockLoggerInfo },
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign((args: unknown) => handler(args), {
          opts,
          trigger,
          fn: handler,
        });
        return fn;
      },
    ),
  },
}));

import { digestDaily } from "@/inngest/functions/digest-daily";
import type { DailyDigestData } from "@/lib/provider/digest-data";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (digestDaily as any)["fn"] as (args: {
    step: ReturnType<typeof makeStep>;
  }) => Promise<{ sent: number; skippedQuiet: number }>;
}

function emptyDigest(
  over: Partial<DailyDigestData> = {},
): DailyDigestData {
  return {
    todaysJobs: [],
    pendingQuotes: [],
    overdueInvoices: [],
    newMessageCount: 0,
    newMessagePreviews: [],
    upcomingJobsCount: 0,
    lifetimeJobsCompleted: 3,
    bookingUrl: null,
    ...over,
  };
}

const TENANT = "11111111-1111-1111-1111-111111111111";

const sampleJob: DailyDigestData["todaysJobs"][number] = {
  scheduledAt: new Date("2026-08-07T14:00:00.000Z"),
  serviceName: "Lawn",
  customerName: "Pat",
  address: "1 Main St, Austin, TX",
  status: "confirmed",
};

function enabledProvider() {
  return {
    tenantId: TENANT,
    channelPolicy: {
      email: { dailyDigest: true, outboundEnabled: true },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadLanguage.mockResolvedValue("en");
  mockActorFindFirst.mockResolvedValue({ email: "provider@example.com" });
  mockSendOutboundEmail.mockResolvedValue({
    status: "sent",
    messageId: "m1",
    threadId: "t1",
  });
  mockGetDailyDigestData.mockResolvedValue(emptyDigest());
});

describe("digestDaily action-only gate", () => {
  it("skips a quiet day including the first empty day", async () => {
    mockFindMany.mockResolvedValue([enabledProvider()]);

    const result = await getHandler()({ step: makeStep() });

    expect(result).toEqual({ sent: 0, skippedQuiet: 1 });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith("digest_daily.skipped_quiet", {
      tenantId: TENANT,
    });
  });

  it("sends when there is a job today", async () => {
    mockFindMany.mockResolvedValue([enabledProvider()]);
    mockGetDailyDigestData.mockResolvedValue(
      emptyDigest({ todaysJobs: [sampleJob] }),
    );

    const result = await getHandler()({ step: makeStep() });

    expect(result).toEqual({ sent: 1, skippedQuiet: 0 });
    expect(mockSendOutboundEmail).toHaveBeenCalledTimes(1);
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyHtml: "<p>html</p>",
        bodyText: "body",
        trigger: "daily_digest",
      }),
    );
  });

  it("sends when Needs You is open", async () => {
    mockFindMany.mockResolvedValue([enabledProvider()]);
    mockGetDailyDigestData.mockResolvedValue(
      emptyDigest({
        needsYouItems: [{ title: "Quote for Miles", ageDays: 2 }],
      }),
    );

    const result = await getHandler()({ step: makeStep() });

    expect(result).toEqual({ sent: 1, skippedQuiet: 0 });
    expect(mockSendOutboundEmail).toHaveBeenCalledTimes(1);
  });

  it("sends when there are new customer messages", async () => {
    mockFindMany.mockResolvedValue([enabledProvider()]);
    mockGetDailyDigestData.mockResolvedValue(
      emptyDigest({ newMessageCount: 1 }),
    );

    const result = await getHandler()({ step: makeStep() });

    expect(result).toEqual({ sent: 1, skippedQuiet: 0 });
  });

  it("sends when an invoice is overdue", async () => {
    mockFindMany.mockResolvedValue([enabledProvider()]);
    mockGetDailyDigestData.mockResolvedValue(
      emptyDigest({
        overdueInvoices: [
          {
            invoiceNumber: "INV-1042",
            customerName: "Sarah",
            totalCents: 17500,
            daysSinceSent: 8,
          },
        ],
      }),
    );

    const result = await getHandler()({ step: makeStep() });

    expect(result).toEqual({ sent: 1, skippedQuiet: 0 });
  });

  it("skips pending-quotes-only days", async () => {
    mockFindMany.mockResolvedValue([enabledProvider()]);
    mockGetDailyDigestData.mockResolvedValue(
      emptyDigest({
        pendingQuotes: [
          {
            customerName: "Pat",
            totalCents: 10000,
            sentAt: new Date("2026-07-01T12:00:00.000Z"),
            daysSinceSent: 3,
          },
        ],
      }),
    );

    const result = await getHandler()({ step: makeStep() });

    expect(result).toEqual({ sent: 0, skippedQuiet: 1 });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });
});
