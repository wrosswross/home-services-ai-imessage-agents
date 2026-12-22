import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const mockActorFindFirst = vi.fn();
const mockActorCreate = vi.fn();
const mockMemoryFindFirst = vi.fn();
const mockMemoryCreate = vi.fn();
const mockConversationFindFirst = vi.fn();
const mockEventCreate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: {
      findFirst: (...args: unknown[]) => mockActorFindFirst(...args),
      create: (...args: unknown[]) => mockActorCreate(...args),
    },
    customerMemoryEntry: {
      findFirst: (...args: unknown[]) => mockMemoryFindFirst(...args),
      create: (...args: unknown[]) => mockMemoryCreate(...args),
    },
    conversation: {
      findFirst: (...args: unknown[]) => mockConversationFindFirst(...args),
    },
    conversationEvent: {
      create: (...args: unknown[]) => mockEventCreate(...args),
    },
  },
}));

const mockGetCustomerReachability = vi.fn();
vi.mock("@/lib/memory/reachability", () => ({
  getCustomerReachability: (...args: unknown[]) =>
    mockGetCustomerReachability(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: (
      _config: unknown,
      _trigger: unknown,
      handler: unknown,
    ) => handler,
  },
}));

import { syncDashboardQuote } from "@/inngest/functions/sync-dashboard-events";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const TENANT_ID = "tenant-001";
const CUSTOMER_USER_ID = "user-abc";
const CUSTOMER_EMAIL = "alice@example.com";
const QUOTE_ID = "quote-123";
const ACTOR_ID = "actor-xyz";
const CONVERSATION_ID = "conv-001";

const baseEvent = {
  data: {
    tenantId: TENANT_ID,
    customerUserId: CUSTOMER_USER_ID,
    customerEmail: CUSTOMER_EMAIL,
    quoteId: QUOTE_ID,
  },
};

const mockStep = {
  run: vi.fn((_name: string, fn: () => Promise<unknown>) => fn()),
};

// The mock turns createFunction into the raw handler
const handler = syncDashboardQuote as unknown as (args: {
  event: typeof baseEvent;
  step: typeof mockStep;
}) => Promise<unknown>;

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("syncDashboardQuote", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default: actor exists, no existing memory, conversation exists, reachable
    mockActorFindFirst.mockResolvedValue({
      id: ACTOR_ID,
      phoneE164: "+15551234567",
      email: CUSTOMER_EMAIL,
    });
    mockMemoryFindFirst.mockResolvedValue(null);
    mockMemoryCreate.mockResolvedValue({ id: "mem-001" });
    mockConversationFindFirst.mockResolvedValue({ id: CONVERSATION_ID });
    mockEventCreate.mockResolvedValue({ id: "evt-001" });
    mockGetCustomerReachability.mockResolvedValue({
      canSms: true,
      canEmail: true,
      channels: ["sms", "email"],
      smsConversationId: CONVERSATION_ID,
      emailConversationId: null,
    });
  });

  it("creates memory entry with source 'dashboard' and category 'history'", async () => {
    await handler({ event: baseEvent, step: mockStep });

    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        customerActorId: ACTOR_ID,
        source: "dashboard",
        category: "history",
        content: expect.stringContaining(QUOTE_ID),
      }),
    });
  });

  it("creates ConversationEvent with kind 'dashboard_action' when conversation exists", async () => {
    await handler({ event: baseEvent, step: mockStep });

    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        conversationId: CONVERSATION_ID,
        customerActorId: ACTOR_ID,
        kind: "dashboard_action",
        summary: "Quote created via dashboard",
        metadata: { quoteId: QUOTE_ID, source: "dashboard" },
      }),
    });
  });

  it("skips event creation when no conversation exists", async () => {
    mockConversationFindFirst.mockResolvedValue(null);

    const result = await handler({ event: baseEvent, step: mockStep });

    expect(mockEventCreate).not.toHaveBeenCalled();
    expect(result).toEqual({ synced: true, channels: ["sms", "email"] });
  });

  it("creates actor from customerEmail when actor does not exist", async () => {
    mockActorFindFirst.mockResolvedValue(null);
    mockActorCreate.mockResolvedValue({
      id: "new-actor-id",
      phoneE164: null,
      email: CUSTOMER_EMAIL,
    });
    mockGetCustomerReachability.mockResolvedValue({
      canSms: false,
      canEmail: true,
      channels: ["email"],
      smsConversationId: null,
      emailConversationId: null,
    });

    await handler({ event: baseEvent, step: mockStep });

    expect(mockActorCreate).toHaveBeenCalledWith({
      data: {
        kind: "homeowner",
        email: CUSTOMER_EMAIL,
        linkedUserId: CUSTOMER_USER_ID,
      },
      select: { id: true, phoneE164: true, email: true },
    });
  });

  it("returns skipped when no customerUserId is provided", async () => {
    const noUserEvent = {
      data: {
        tenantId: TENANT_ID,
        customerUserId: "",
        customerEmail: CUSTOMER_EMAIL,
        quoteId: QUOTE_ID,
      },
    };

    const result = await handler({ event: noUserEvent, step: mockStep });

    expect(result).toEqual({ skipped: "no_customer_user_id" });
    expect(mockActorFindFirst).not.toHaveBeenCalled();
  });

  it("returns unreachable when customer has no available channels", async () => {
    mockGetCustomerReachability.mockResolvedValue({
      canSms: false,
      canEmail: false,
      channels: [],
      smsConversationId: null,
      emailConversationId: null,
    });

    const result = await handler({ event: baseEvent, step: mockStep });

    expect(result).toEqual({
      synced: false,
      reason: "customer_unreachable",
    });
  });

  it("does not create duplicate memory entry when one already exists", async () => {
    mockMemoryFindFirst.mockResolvedValue({ id: "existing-mem" });

    await handler({ event: baseEvent, step: mockStep });

    expect(mockMemoryCreate).not.toHaveBeenCalled();
  });
});
