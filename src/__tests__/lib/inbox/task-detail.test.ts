import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    inboxTask: { findFirst: vi.fn() },
    inboxTaskEvent: { findMany: vi.fn() },
    message: { findFirst: vi.fn() },
    conversation: { findFirst: vi.fn() },
  },
}));

import { deriveTaskState, loadTaskDetail } from "@/lib/inbox/task-detail";
import { prisma } from "@/lib/prisma";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const TASK_ID = "22222222-2222-4222-8222-222222222222";
const BOOKING_ID = "33333333-3333-4333-8333-333333333333";

function baseTask(metadata: unknown) {
  return {
    id: TASK_ID,
    kind: "callback_requested" as const,
    status: "open" as const,
    title: "New quote visit from Jane Doe",
    preview: "Gutter cleaning quote visit",
    createdAt: new Date("2026-07-01T10:00:00.000Z"),
    referencedConversationId: "44444444-4444-4444-8444-444444444444",
    subjectActorId: null,
    metadata,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([]);
  vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null as never);
  vi.mocked(prisma.inboxTaskEvent.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.message.findFirst).mockResolvedValue(null as never);
});

describe("loadTaskDetail — booking field", () => {
  it("returns the live booking status when metadata.bookingId is present", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({
        trigger: "storefront_booking",
        bookingId: BOOKING_ID,
        quoteRequested: true,
      }) as never,
    );
    mockQueryRaw.mockResolvedValueOnce([{ status: "requested" }]);

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail).not.toBeNull();
    expect(detail!.booking).toEqual({
      id: BOOKING_ID,
      status: "requested",
      quoteRequested: true,
    });
  });

  it("reflects a booking already resolved on another surface", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({ bookingId: BOOKING_ID, quoteRequested: false }) as never,
    );
    mockQueryRaw.mockResolvedValueOnce([{ status: "accepted" }]);

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail!.booking).toEqual({
      id: BOOKING_ID,
      status: "accepted",
      quoteRequested: false,
    });
  });

  it("is null when metadata has no bookingId", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({ trigger: "storefront_booking" }) as never,
    );

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail!.booking).toBeNull();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("is null when the referenced booking no longer exists", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({ bookingId: BOOKING_ID, quoteRequested: true }) as never,
    );
    mockQueryRaw.mockResolvedValueOnce([]);

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail!.booking).toBeNull();
  });

  it("returns null draftDocument when no draft artifact or customer draft exists", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({ trigger: "storefront_booking" }) as never,
    );

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail!.draftDocument ?? null).toBeNull();
  });
});

describe("loadTaskDetail — addressReview field", () => {
  const CUSTOMER_ID = "55555555-5555-4555-8555-555555555555";

  it("exposes addressReview when metadata.addressUnresolved is true", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({
        bookingId: BOOKING_ID,
        customerId: CUSTOMER_ID,
        addressUnresolved: true,
        addressFreeText: "123 Main St",
        quoteRequested: true,
      }) as never,
    );
    mockQueryRaw.mockResolvedValueOnce([{ status: "requested" }]);

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail!.addressReview).toEqual({
      customerId: CUSTOMER_ID,
      bookingId: BOOKING_ID,
      addressFreeText: "123 Main St",
      addressUnresolved: true,
    });
  });

  it("is null when address is already resolved", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({
        bookingId: BOOKING_ID,
        customerId: CUSTOMER_ID,
        addressUnresolved: false,
      }) as never,
    );
    mockQueryRaw.mockResolvedValueOnce([{ status: "requested" }]);

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail!.addressReview).toBeNull();
  });
});

function event(
  kind:
    | "provider_request"
    | "village_reply"
    | "village_error"
    | "sweeper_nudge"
    | "action_receipt"
    | "external_outcome"
    | "delivery_failure",
  body = "x",
) {
  return {
    id: crypto.randomUUID(),
    kind,
    body,
    delegateId: null,
    createdAt: new Date(),
  };
}

describe("deriveTaskState", () => {
  it("returns new for an empty timeline", () => {
    expect(deriveTaskState([])).toBe("new");
  });

  it("returns village_working right after a provider request", () => {
    expect(deriveTaskState([event("provider_request")])).toBe("village_working");
  });

  it("returns village_replied after a plain reply", () => {
    expect(
      deriveTaskState([event("provider_request"), event("village_reply", "All set.")]),
    ).toBe("village_replied");
  });

  it("returns needs_reply when the reply asks for confirmation", () => {
    expect(
      deriveTaskState([
        event("provider_request"),
        event("village_reply", "Here's the draft. Ready to send?"),
      ]),
    ).toBe("needs_reply");
  });

  it("returns village_error after an error event", () => {
    expect(
      deriveTaskState([event("provider_request"), event("village_error")]),
    ).toBe("village_error");
  });

  it("returns needs_reply after a sweeper nudge", () => {
    expect(deriveTaskState([event("sweeper_nudge")])).toBe("needs_reply");
  });

  it("returns village_replied after an action receipt", () => {
    expect(deriveTaskState([event("action_receipt")])).toBe("village_replied");
  });

  it("returns needs_reply after delivery failure or a new external outcome", () => {
    expect(deriveTaskState([event("delivery_failure")])).toBe("needs_reply");
    expect(deriveTaskState([event("external_outcome")])).toBe("needs_reply");
  });
});

describe("loadTaskDetail — receipt deliveries", () => {
  it("surfaces a persisted multi-channel receipt on the detail payload", async () => {
    vi.mocked(prisma.inboxTask.findFirst).mockResolvedValueOnce(
      baseTask({}) as never,
    );
    vi.mocked(prisma.inboxTaskEvent.findMany).mockResolvedValueOnce([
      {
        id: "evt-1",
        kind: "action_receipt",
        body: "Quote sent to the customer.",
        delegateId: null,
        createdAt: new Date("2026-08-29T16:00:00.000Z"),
        metadata: {
          receipt: {
            recipient: "Ada",
            channel: "sms",
            timestamp: "2026-08-29T16:00:00.000Z",
            providerActionState: "done",
            externalOutcomeState: "pending",
            entityKind: "quote",
            entityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            delivery: { status: "sent" },
            deliveries: [
              { channel: "sms", status: "sent" },
              { channel: "email", status: "failed", reasonCode: "no_email" },
            ],
          },
        },
      },
    ] as never);

    const detail = await loadTaskDetail(TENANT_ID, TASK_ID);

    expect(detail?.receipt?.channel).toBe("sms");
    expect(detail?.receipt?.deliveries).toEqual([
      { channel: "sms", status: "sent" },
      { channel: "email", status: "failed", reasonCode: "no_email" },
    ]);
  });
});
