import { describe, it, expect, vi, beforeEach } from "vitest";

const mockConversationFindMany = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockConversationEventFindMany = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());
const mockResolveTarget = vi.hoisted(() => vi.fn());
const mockFindExistingGroup = vi.hoisted(() => vi.fn());
const mockResolveProviderPhone = vi.hoisted(() => vi.fn());
const mockIsSmsSuppressed = vi.hoisted(() => vi.fn());
const mockLoggerInfo = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findMany: mockConversationFindMany,
      findFirst: mockConversationFindFirst,
    },
    conversationEvent: {
      findMany: mockConversationEventFindMany,
      create: mockConversationEventCreate,
    },
  },
}));

vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: mockResolveTarget,
  findExistingCustomerGroup: mockFindExistingGroup,
  resolveProviderPhone: mockResolveProviderPhone,
}));

vi.mock("@/lib/suppression/sms", () => ({
  isSmsSuppressed: mockIsSmsSuppressed,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: mockLoggerInfo },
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

import { sweepGroupRepair } from "@/inngest/functions/sweep-group-repair";

function runSweep() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = (sweepGroupRepair as any)["fn"] as (args: {
    step: { run: (name: string, fn: () => unknown) => unknown };
  }) => Promise<unknown>;
  return handler({
    run: vi.fn(),
    step: { run: (_n: string, fn: () => unknown) => fn() },
  } as never);
}

function candidate(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "dm-conv-1",
    tenantId: "tenant-1",
    linkedProviderProfileId: "tenant-1",
    participants: [
      {
        actorId: "cust-1",
        phoneE164: "+14045550100",
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsSmsSuppressed.mockResolvedValue(false);
  mockConversationFindMany.mockResolvedValue([candidate()]);
  mockConversationFindFirst.mockResolvedValue(null);
  mockConversationEventFindMany.mockResolvedValue([]);
  mockConversationEventCreate.mockResolvedValue({ id: "evt-1" });
  mockResolveProviderPhone.mockResolvedValue({
    phoneE164: "+14045550001",
    actorId: "prov-1",
    businessName: "Pro Wash",
  });
  mockFindExistingGroup.mockResolvedValue({
    conversationId: "group-conv-1",
    groupId: "grp-1",
    pendingOpener: false,
  });
  mockResolveTarget.mockResolvedValue({
    chatId: "grp-1",
    conversationId: "group-conv-1",
    isGroup: true,
    fromPhoneE164: "+15550001111",
  });
});

describe("sweepGroupRepair", () => {
  it("heals an attributed homeowner_dm into an existing customer_group", async () => {
    const result = await runSweep();

    expect(mockFindExistingGroup).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550100",
      providerPhoneE164: "+14045550001",
    });
    expect(mockResolveTarget).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550100",
    });
    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ healed: 1, failed: 0 });
  });

  it("skips suppressed customer phones before acting", async () => {
    mockIsSmsSuppressed.mockResolvedValue(true);

    const result = await runSweep();

    expect(mockResolveTarget).not.toHaveBeenCalled();
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ candidates: 0, healed: 0 });
  });

  it("skips when no existing customer_group (does not create a room)", async () => {
    mockFindExistingGroup.mockResolvedValueOnce(null);

    const result = await runSweep();

    expect(mockResolveTarget).not.toHaveBeenCalled();
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      "sweep_group_repair.skip_no_existing_group",
      expect.objectContaining({
        tenantId: "tenant-1",
        conversationId: "dm-conv-1",
      }),
    );
    expect(result).toMatchObject({ healed: 0, skipped: 1 });
  });

  it("respects the per-conversation heal cap", async () => {
    mockConversationEventFindMany.mockResolvedValue([
      { createdAt: new Date(), metadata: { source: "group_repair_sweeper" } },
      { createdAt: new Date(), metadata: { source: "group_repair_sweeper" } },
      { createdAt: new Date(), metadata: { source: "group_repair_sweeper" } },
    ]);

    const result = await runSweep();

    expect(mockResolveTarget).not.toHaveBeenCalled();
    expect(result).toMatchObject({ healed: 0, skipped: 1 });
  });
});
