import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { buildTodoList } from "@/lib/assistant/todo-list";
import { card } from "@/lib/tools/shared/card";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

const LABEL_MAX = 32;

export const focusTodoItem = createTool({
  name: "focus_todo_item",
  description:
    "Put one to-do item in front of the provider with its two exits. Call this each time " +
    "you move to the next item in the guided to-do session, right before you explain it. " +
    "Write both exit labels for THIS item in a few words: deferLabel is the way to push it " +
    '("Tomorrow", "Try again Friday", "After the 2pm job"), dismissLabel is the way to ' +
    'drop it because it no longer needs doing ("Dana already paid", "Ortiz passed", ' +
    '"Not needed"). deferDays is how many days the defer exit pushes the item (default 1).',
  parameters: z.object({
    itemKey: z
      .string()
      .describe("Item key from get_todo_list, e.g. invoice:<id>"),
    deferLabel: z
      .string()
      .max(LABEL_MAX)
      .describe("Chip label for deferring this item"),
    dismissLabel: z
      .string()
      .max(LABEL_MAX)
      .describe("Chip label for dismissing this item"),
    deferDays: z.number().int().min(1).max(30).optional(),
  }),
  handler: async (input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const list = await buildTodoList(ctx.tenantId, new Date());
    const item = list.items.find((entry) => entry.key === input.itemKey);
    if (!item) {
      return `FAILED: no item with key ${input.itemKey} on today's list. Call get_todo_list again.`;
    }
    if (item.status !== "open") {
      return `FAILED: ${item.title} is already ${item.status}. Pick an open item.`;
    }
    const deferDays = input.deferDays ?? 1;
    const deferLabel = input.deferLabel.trim() || "Tomorrow";
    const dismissLabel = input.dismissLabel.trim() || "Already handled";
    const text = [
      `OK: now on "${item.title}" [${item.key}]. ${item.detail}`,
      `Exits shown: defer "${deferLabel}" (${deferDays} day${deferDays === 1 ? "" : "s"}), dismiss "${dismissLabel}".`,
      "When the provider taps an exit, their reply is the chip text; apply it with update_todo_item.",
    ].join("\n");
    return toolResultWithUi(
      text,
      card("todo_focus", {
      item: {
        key: item.key,
        title: item.title,
        detail: item.detail,
        source: item.source,
        status: item.status,
        amountCents: item.amountCents,
      },
      exits: [
        {
          kind: "defer",
          label: deferLabel,
          prompt: `${deferLabel}. Defer "${item.title}" by ${deferDays} day${deferDays === 1 ? "" : "s"}.`,
        },
        {
          kind: "dismiss",
          label: dismissLabel,
          prompt: `${dismissLabel}. Take "${item.title}" off the list.`,
        },
      ],
      }),
    );
  },
});
