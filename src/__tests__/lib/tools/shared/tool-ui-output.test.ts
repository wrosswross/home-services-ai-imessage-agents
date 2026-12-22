import { describe, expect, it } from "vitest";

import {
  isToolEntityCardOutput,
  isToolTodoFocusUi,
  isToolTodoListUi,
} from "@/lib/tools/shared/tool-ui-output";

const ITEM = {
  key: "invoice:1",
  title: "Nudge Dana, $125",
  source: "invoice",
  status: "open",
  amountCents: 12500,
};

describe("to-do tool UI guards", () => {
  it("recognizes a valid to-do list", () => {
    expect(
      isToolTodoListUi({
        kind: "todo_list",
        dateKey: "2026-09-02",
        dateLabel: "Wed, Sep 2",
        items: [ITEM],
      }),
    ).toBe(true);
  });

  it("rejects malformed list items", () => {
    expect(
      isToolTodoListUi({
        kind: "todo_list",
        dateKey: "2026-09-02",
        dateLabel: "Wed, Sep 2",
        items: [{ ...ITEM, status: "waiting" }],
      }),
    ).toBe(false);
  });

  it("recognizes focus UI and rejects incomplete exits", () => {
    expect(
      isToolTodoFocusUi({
        kind: "todo_focus",
        item: { ...ITEM, detail: "INV-12, 1 day overdue" },
        exits: [
          { kind: "defer", label: "Tomorrow", prompt: "Defer this." },
          {
            kind: "dismiss",
            label: "Dana already paid",
            prompt: "Take this off the list.",
          },
        ],
      }),
    ).toBe(true);

    expect(
      isToolTodoFocusUi({
        kind: "todo_focus",
        item: { ...ITEM, detail: "INV-12, 1 day overdue" },
        exits: [{ kind: "defer", label: "Tomorrow" }],
      }),
    ).toBe(false);
  });

  it("does not treat discriminated to-do UI as an entity card", () => {
    expect(
      isToolEntityCardOutput({
        kind: "todo_list",
        entityKind: "invoice",
        entityId: "invoice-1",
      }),
    ).toBe(false);
  });
});
