import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildTodoList,
  buildTodoListUi,
  formatTodoListText,
} from "@/lib/assistant/todo-list";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

export const getTodoList = createTool({
  name: "get_todo_list",
  description:
    "Build today's to-do list for this provider: today's jobs, open Needs You tasks, " +
    "overdue and unpaid invoices, quotes waiting on a reply, and unread customer texts, " +
    "with what they already marked done or deferred. Call this to start or resume the " +
    'guided to-do session ("work through my list", "what\'s on today", "clear my list"). ' +
    "Returns items with stable keys to pass to focus_todo_item and update_todo_item.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const list = await buildTodoList(ctx.tenantId, new Date());
    return toolResultWithUi(formatTodoListText(list), buildTodoListUi(list));
  },
});
