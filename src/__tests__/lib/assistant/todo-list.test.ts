import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockExecuteRaw = vi.hoisted(() => vi.fn());
const mockGetTodaysBookings = vi.hoisted(() => vi.fn());
const mockListNeedsYouRows = vi.hoisted(() => vi.fn());
const mockListUnreadCustomerThreads = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
  },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getTodaysBookings: mockGetTodaysBookings,
}));

vi.mock("@/lib/inbox/needs-you", () => ({
  listNeedsYouRows: mockListNeedsYouRows,
}));

vi.mock("@/lib/inbox/briefing", () => ({
  listUnreadCustomerThreads: mockListUnreadCustomerThreads,
}));

vi.mock("@/lib/scheduling/timezone", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/scheduling/timezone")>();
  return {
    ...actual,
    getProviderTimezone: mockGetProviderTimezone,
  };
});

import {
  buildTodoList,
  clearTodoItemState,
  deferUntilDate,
  formatTodoListText,
  loadTodoItemStates,
  openTodoItems,
  setTodoItemState,
} from "@/lib/assistant/todo-list";

const NOW = new Date("2026-09-02T16:00:00.000Z");

function sqlText(query: unknown): string {
  if (query && typeof query === "object" && "strings" in query) {
    return (query as { strings: readonly string[] }).strings.join(" ");
  }
  return String(query);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetProviderTimezone.mockResolvedValue("America/New_York");
  mockGetTodaysBookings.mockResolvedValue([]);
  mockListNeedsYouRows.mockResolvedValue([]);
  mockListUnreadCustomerThreads.mockResolvedValue([]);
  mockQueryRaw.mockImplementation(async (query: unknown) => {
    const sql = sqlText(query);
    if (sql.includes("public.invoices")) return [];
    if (sql.includes("public.quotes")) return [];
    if (sql.includes("assistant_todo_item_states")) return [];
    return [];
  });
  mockExecuteRaw.mockResolvedValue(1);
});

describe("buildTodoList", () => {
  it("merges sources, applies state, and keeps the suggested order", async () => {
    mockListUnreadCustomerThreads.mockResolvedValue([
      {
        conversationId: "thread-1",
        contactName: "Maya",
        preview: "Can we move it to Friday?",
        channel: "sms",
        lastInboundAt: NOW.toISOString(),
      },
    ]);
    mockListNeedsYouRows.mockResolvedValue([
      {
        id: "task-1",
        title: "Approve Maya's quote",
        preview: "Ready to send?",
        referencedThread: { contactDisplayName: "Maya" },
        draftDocument: { totalCents: 18000 },
      },
    ]);
    mockGetTodaysBookings.mockResolvedValue([
      {
        id: "booking-1",
        status: "accepted",
        scheduledAt: new Date("2026-09-02T19:00:00.000Z"),
        estimatedDurationMin: 60,
        customerFirstName: "Lee",
        customerLastName: "Ng",
        customerPhone: null,
        addressLine1: "12 Oak St",
        city: "Atlanta",
        state: "GA",
        zip: "30309",
        quotedAmountCents: 25000,
        serviceCategoryName: "Pressure washing",
      },
    ]);
    mockQueryRaw.mockImplementation(async (query: unknown) => {
      const sql = sqlText(query);
      if (sql.includes("public.invoices")) {
        return [
          {
            id: "invoice-1",
            invoice_number: "INV-12",
            customer_name: "Dana",
            total_cents: 12500,
            sent_at: new Date("2026-08-25T16:00:00.000Z"),
            due_at: new Date("2026-09-01T16:00:00.000Z"),
            status: "sent",
          },
        ];
      }
      if (sql.includes("public.quotes")) {
        return [
          {
            id: "quote-1",
            customer_name: "Ortiz",
            total_cents: 30000,
            sent_at: new Date("2026-08-30T16:00:00.000Z"),
          },
        ];
      }
      if (sql.includes("assistant_todo_item_states")) {
        return [
          {
            itemKey: "thread:thread-1",
            status: "done",
            note: "Replied",
            deferUntil: null,
          },
          {
            itemKey: "task:task-1",
            status: "dismissed",
            note: "Customer passed",
            deferUntil: null,
          },
          {
            itemKey: "invoice:invoice-1",
            status: "deferred",
            note: "Payday",
            deferUntil: new Date("2026-09-04T04:00:00.000Z"),
          },
        ];
      }
      return [];
    });

    const list = await buildTodoList("tenant-A", NOW);

    expect(list.dateKey).toBe("2026-09-02");
    expect(list.items.map((item) => item.source)).toEqual([
      "thread",
      "invoice",
      "needs_you",
      "quote",
      "job",
    ]);
    expect(list.items.map((item) => item.status)).toEqual([
      "done",
      "deferred",
      "dismissed",
      "open",
      "open",
    ]);
    expect(openTodoItems(list).map((item) => item.key)).toEqual([
      "quote:quote-1",
      "job:booking-1:2026-09-02",
    ]);
    expect(formatTodoListText(list)).toContain("2 open");
    // Stored slot 19:00Z is a 7pm calendar job: print the clock face, not
    // the America/New_York shift (3pm).
    expect(list.items.find((item) => item.source === "job")?.title).toBe(
      "7pm Pressure washing for Lee Ng",
    );
    expect(mockQueryRaw).toHaveBeenCalledTimes(3);
  });

  it("reopens an expired deferral", async () => {
    mockListUnreadCustomerThreads.mockResolvedValue([
      {
        conversationId: "thread-1",
        contactName: "Maya",
        preview: "Checking in",
        channel: "sms",
        lastInboundAt: NOW.toISOString(),
      },
    ]);
    mockQueryRaw.mockImplementation(async (query: unknown) => {
      const sql = sqlText(query);
      if (sql.includes("assistant_todo_item_states")) {
        return [
          {
            itemKey: "thread:thread-1",
            status: "deferred",
            note: "Tomorrow",
            deferUntil: new Date("2026-09-02T15:59:59.000Z"),
          },
        ];
      }
      return [];
    });

    const list = await buildTodoList("tenant-A", NOW);

    expect(list.items[0]?.status).toBe("open");
    expect(list.items[0]?.note).toBeNull();
  });

  it("keeps completed bookings done even when stale overlay state exists", async () => {
    mockGetTodaysBookings.mockResolvedValue([
      {
        id: "booking-1",
        status: "completed",
        scheduledAt: new Date("2026-09-02T19:00:00.000Z"),
        estimatedDurationMin: 60,
        customerFirstName: "Lee",
        customerLastName: "Ng",
        customerPhone: null,
        addressLine1: "12 Oak St",
        city: "Atlanta",
        state: "GA",
        zip: "30309",
        quotedAmountCents: 25000,
        serviceCategoryName: "Pressure washing",
      },
    ]);
    mockQueryRaw.mockImplementation(async (query: unknown) => {
      const sql = sqlText(query);
      if (sql.includes("assistant_todo_item_states")) {
        return [
          {
            itemKey: "job:booking-1:2026-09-02",
            status: "dismissed",
            note: "stale",
            deferUntil: null,
          },
        ];
      }
      return [];
    });

    const list = await buildTodoList("tenant-A", NOW);

    expect(list.items[0]?.key).toBe("job:booking-1:2026-09-02");
    expect(list.items[0]?.status).toBe("done");
    expect(list.items[0]?.note).toBeNull();
  });
});

describe("to-do item state", () => {
  it("skips the database when there are no item keys", async () => {
    await expect(loadTodoItemStates("tenant-A", [])).resolves.toEqual(new Map());
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("upserts and clears state within the tenant", async () => {
    const deferUntil = new Date("2026-09-03T04:00:00.000Z");

    await setTodoItemState("tenant-A", "invoice:1", "deferred", {
      note: "Tomorrow",
      deferUntil,
    });
    await clearTodoItemState("tenant-A", "invoice:1");

    expect(mockExecuteRaw).toHaveBeenCalledTimes(2);
  });

  it("returns local midnight after a DST transition", () => {
    const now = new Date("2026-03-08T16:00:00.000Z");

    expect(deferUntilDate(now, "America/New_York", 1).toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    );
  });
});
