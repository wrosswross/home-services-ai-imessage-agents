import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildTodoList,
  buildTodoListUi,
  clearTodoItemState,
  deferUntilDate,
  formatTodoListText,
  setTodoItemState,
} from "@/lib/assistant/todo-list";
import { resolveInboxTask } from "@/lib/inbox/create-inbox-task";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

export const updateTodoItem = createTool({
  name: "update_todo_item",
  description:
    "Record what happened to a to-do item: done (handled, including when you completed the " +
    "action for them), deferred (push it by deferDays, default 1), dismissed (no longer needs " +
    "doing), or open (undo). A Needs You task marked done or dismissed is resolved for real. " +
    "Returns the refreshed list; move to the next open item after this.",
  parameters: z.object({
    itemKey: z.string().describe("Item key from get_todo_list"),
    status: z.enum(["done", "deferred", "dismissed", "open"]),
    note: z
      .string()
      .max(200)
      .optional()
      .describe("Why, in the provider's words"),
    deferDays: z.number().int().min(1).max(30).optional(),
  }),
  handler: async (input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const now = new Date();
    const before = await buildTodoList(ctx.tenantId, now);
    const item = before.items.find((entry) => entry.key === input.itemKey);
    if (!item) {
      return `FAILED: no item with key ${input.itemKey} on today's list. Call get_todo_list again.`;
    }

    if (input.status === "open") {
      await clearTodoItemState(ctx.tenantId, item.key);
    } else {
      if (
        item.source === "needs_you" &&
        (input.status === "done" || input.status === "dismissed")
      ) {
        const result = await resolveInboxTask({
          tenantId: ctx.tenantId,
          taskId: item.entityId,
          action: input.status === "done" ? "resolve" : "dismiss",
          resolvedByActorId: ctx.actorId,
        });
        if (!result.ok) {
          return `FAILED: could not update the Needs You task behind "${item.title}" (${result.reason}).`;
        }
      }

      const deferUntil =
        input.status === "deferred"
          ? deferUntilDate(now, before.timezone, input.deferDays ?? 1)
          : null;
      await setTodoItemState(ctx.tenantId, item.key, input.status, {
        note: input.note ?? null,
        deferUntil,
      });
    }

    const after = await buildTodoList(ctx.tenantId, now);
    const verb =
      input.status === "done"
        ? "marked done"
        : input.status === "deferred"
          ? `deferred ${input.deferDays ?? 1} day${(input.deferDays ?? 1) === 1 ? "" : "s"}`
          : input.status === "dismissed"
            ? "taken off the list"
            : "reopened";
    const text = `OK: "${item.title}" ${verb}.\n${formatTodoListText(after)}`;
    return toolResultWithUi(text, buildTodoListUi(after));
  },
});
