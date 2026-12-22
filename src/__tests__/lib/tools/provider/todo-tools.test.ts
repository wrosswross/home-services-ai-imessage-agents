import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireCtx = vi.hoisted(() => vi.fn());
const mockBuildTodoList = vi.hoisted(() => vi.fn());
const mockSetTodoItemState = vi.hoisted(() => vi.fn());
const mockClearTodoItemState = vi.hoisted(() => vi.fn());
const mockDeferUntilDate = vi.hoisted(() => vi.fn());
const mockResolveInboxTask = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
}));

vi.mock("@/lib/assistant/todo-list", () => ({
  buildTodoList: mockBuildTodoList,
  setTodoItemState: mockSetTodoItemState,
  clearTodoItemState: mockClearTodoItemState,
  deferUntilDate: mockDeferUntilDate,
  formatTodoListText: vi.fn(() => "Today's to-do list: 1 open."),
  buildTodoListUi: vi.fn((list) => ({
    kind: "todo_list",
    dateKey: list.dateKey,
    dateLabel: list.dateLabel,
    items: list.items,
  })),
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  resolveInboxTask: mockResolveInboxTask,
}));

import { focusTodoItem } from "@/lib/tools/provider/todo/focus-todo-item";
import { getTodoList } from "@/lib/tools/provider/todo/get-todo-list";
import { updateTodoItem } from "@/lib/tools/provider/todo/update-todo-item";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

type Handler = (input: unknown, options: unknown) => Promise<unknown>;

const getHandler = (getTodoList as unknown as { handler: Handler }).handler;
const focusHandler = (focusTodoItem as unknown as { handler: Handler }).handler;
const updateHandler = (updateTodoItem as unknown as { handler: Handler })
  .handler;

const OPEN_ITEM = {
  key: "invoice:invoice-1",
  source: "invoice" as const,
  title: "Nudge Dana, $125",
  detail: "INV-12, 1 day overdue",
  entityId: "invoice-1",
  customerName: "Dana",
  amountCents: 12500,
  rank: 20,
  status: "open" as const,
  note: null,
  deferUntil: null,
};

const LIST = {
  dateKey: "2026-09-02",
  dateLabel: "Wed, Sep 2",
  timezone: "America/New_York",
  items: [OPEN_ITEM],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCtx.mockReturnValue({
    tenantId: "tenant-A",
    actorId: "actor-1",
  });
  mockBuildTodoList.mockResolvedValue(LIST);
  mockSetTodoItemState.mockResolvedValue(undefined);
  mockClearTodoItemState.mockResolvedValue(undefined);
  mockDeferUntilDate.mockReturnValue(
    new Date("2026-09-04T04:00:00.000Z"),
  );
  mockResolveInboxTask.mockResolvedValue({ ok: true });
});

describe("get_todo_list", () => {
  it("uses the resolved tenant and returns list UI", async () => {
    const result = normalizeToolHandlerResult(await getHandler({}, null));

    expect(mockBuildTodoList).toHaveBeenCalledWith(
      "tenant-A",
      expect.any(Date),
    );
    expect(result.text).toContain("1 open");
    expect(result.ui).toMatchObject({
      kind: "todo_list",
      dateKey: "2026-09-02",
    });
  });
});

describe("focus_todo_item", () => {
  it("returns focused item UI with exactly two exits", async () => {
    const result = normalizeToolHandlerResult(
      await focusHandler(
        {
          itemKey: OPEN_ITEM.key,
          deferLabel: "Friday",
          dismissLabel: "Dana already paid",
          deferDays: 2,
        },
        null,
      ),
    );

    expect(result.text).toMatch(/^OK:/);
    expect(result.ui).toMatchObject({
      kind: "todo_focus",
      item: { key: OPEN_ITEM.key },
      exits: [
        { kind: "defer", label: "Friday" },
        { kind: "dismiss", label: "Dana already paid" },
      ],
    });
  });

  it("fails when the item key is unknown", async () => {
    const result = await focusHandler(
      {
        itemKey: "invoice:missing",
        deferLabel: "Tomorrow",
        dismissLabel: "Already handled",
      },
      null,
    );

    expect(result).toContain("FAILED:");
    expect(result).toContain("invoice:missing");
  });

  it("fails when the item is not open", async () => {
    mockBuildTodoList.mockResolvedValue({
      ...LIST,
      items: [{ ...OPEN_ITEM, status: "done" }],
    });

    const result = await focusHandler(
      {
        itemKey: OPEN_ITEM.key,
        deferLabel: "Tomorrow",
        dismissLabel: "Already handled",
      },
      null,
    );

    expect(result).toContain("FAILED:");
    expect(result).toContain("already done");
  });
});

describe("update_todo_item", () => {
  it("defers an item using the provider timezone and returns a fresh list", async () => {
    const after = { ...LIST, items: [{ ...OPEN_ITEM, status: "deferred" }] };
    mockBuildTodoList
      .mockResolvedValueOnce(LIST)
      .mockResolvedValueOnce(after);

    const result = normalizeToolHandlerResult(
      await updateHandler(
        {
          itemKey: OPEN_ITEM.key,
          status: "deferred",
          note: "Payday",
          deferDays: 2,
        },
        null,
      ),
    );

    expect(mockDeferUntilDate).toHaveBeenCalledWith(
      expect.any(Date),
      "America/New_York",
      2,
    );
    expect(mockSetTodoItemState).toHaveBeenCalledWith(
      "tenant-A",
      OPEN_ITEM.key,
      "deferred",
      {
        note: "Payday",
        deferUntil: new Date("2026-09-04T04:00:00.000Z"),
      },
    );
    expect(result.text).toContain("deferred 2 days");
    expect(result.ui).toMatchObject({ kind: "todo_list" });
  });

  it("does not persist state when resolving the Needs You task fails", async () => {
    const taskItem = {
      ...OPEN_ITEM,
      key: "task:task-1",
      source: "needs_you" as const,
      entityId: "task-1",
    };
    mockBuildTodoList.mockResolvedValue({ ...LIST, items: [taskItem] });
    mockResolveInboxTask.mockResolvedValue({
      ok: false,
      reason: "already_resolved",
    });

    const result = await updateHandler(
      { itemKey: taskItem.key, status: "done" },
      null,
    );

    expect(result).toContain("FAILED:");
    expect(mockSetTodoItemState).not.toHaveBeenCalled();
  });

  it("resolves a Needs You task before persisting its state", async () => {
    const taskItem = {
      ...OPEN_ITEM,
      key: "task:task-1",
      source: "needs_you" as const,
      entityId: "task-1",
    };
    mockBuildTodoList
      .mockResolvedValueOnce({ ...LIST, items: [taskItem] })
      .mockResolvedValueOnce({ ...LIST, items: [] });

    await updateHandler({ itemKey: taskItem.key, status: "dismissed" }, null);

    expect(mockResolveInboxTask).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      taskId: "task-1",
      action: "dismiss",
      resolvedByActorId: "actor-1",
    });
    expect(mockResolveInboxTask.mock.invocationCallOrder[0]).toBeLessThan(
      mockSetTodoItemState.mock.invocationCallOrder[0]!,
    );
  });

  it("does not resolve a Needs You task for non-task items", async () => {
    await updateHandler({ itemKey: OPEN_ITEM.key, status: "done" }, null);

    expect(mockResolveInboxTask).not.toHaveBeenCalled();
    expect(mockSetTodoItemState).toHaveBeenCalledWith(
      "tenant-A",
      OPEN_ITEM.key,
      "done",
      { note: null, deferUntil: null },
    );
  });

  it("clears persisted state when reopening an item", async () => {
    await updateHandler({ itemKey: OPEN_ITEM.key, status: "open" }, null);

    expect(mockClearTodoItemState).toHaveBeenCalledWith(
      "tenant-A",
      OPEN_ITEM.key,
    );
    expect(mockSetTodoItemState).not.toHaveBeenCalled();
  });
});
