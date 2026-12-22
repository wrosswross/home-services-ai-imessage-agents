// Advance open Needs You tasks when Village confirms the underlying work.
//
// Draft/create quote or invoice must not complete a task. Confirmed sends and
// an allowlisted set of successful mutations may move to awaiting_outcome or
// resolved. LLM tool names outside this map never advance a task.
// Identity is required: preferredTaskId, referencedConversationId, or subjectActorId.

import type { InboxTaskKind } from "@prisma/client";

import type { SerializedToolCall } from "@/agents/shared/run-loop";
import { parseDocumentToolDelivery } from "@/lib/inbox/document-delivery-result";
import {
  ACTIONABLE_INBOX_TASK_STATUSES,
  buildActionReceipt,
  transitionInboxTaskWithReceipt,
} from "@/lib/inbox/task-lifecycle";
import type { InboxActionReceipt, InboxChannel } from "@/lib/inbox/types";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type TaskCompletionSource =
  | "provider_sms"
  | "inbox_delegate"
  | "pending_relay";

export type TaskAdvancementStatus = "awaiting_outcome" | "resolved";

type ToolAdvancementRule = {
  toolName: string;
  successPattern: RegExp;
  nextStatus: TaskAdvancementStatus;
  requiresAcceptedDelivery?: boolean;
};

export type TaskAdvancement = {
  toolName: string;
  nextStatus: TaskAdvancementStatus;
  resultText: string;
};

/** Allowlisted confirmed sends / mutations. Draft/create tools are omitted. */
const TOOL_RULES_BY_KIND: Partial<Record<InboxTaskKind, ToolAdvancementRule[]>> = {
  quote_requested: [
    {
      toolName: "send_quote",
      successPattern: /(?:Quote delivered|Quote was already delivered)/i,
      nextStatus: "awaiting_outcome",
      requiresAcceptedDelivery: true,
    },
    {
      toolName: "send_invoice",
      successPattern: /(?:Invoice delivered|Invoice was already delivered)/i,
      nextStatus: "awaiting_outcome",
      requiresAcceptedDelivery: true,
    },
  ],
  callback_requested: [
    { toolName: "relay_to_customer", successPattern: /(?:^OK:\s*)?Message sent to/i, nextStatus: "resolved" },
    {
      toolName: "send_calendar_invite",
      successPattern: /^(?:OK:\s*)?Calendar invite sent/i,
      nextStatus: "awaiting_outcome",
    },
    {
      toolName: "send_quote",
      successPattern: /(?:Quote delivered|Quote was already delivered)/i,
      nextStatus: "awaiting_outcome",
      requiresAcceptedDelivery: true,
    },
  ],
  confirm_send: [
    { toolName: "relay_to_customer", successPattern: /(?:^OK:\s*)?Message sent to/i, nextStatus: "resolved" },
    {
      toolName: "send_quote",
      successPattern: /(?:Quote delivered|Quote was already delivered)/i,
      nextStatus: "awaiting_outcome",
      requiresAcceptedDelivery: true,
    },
    {
      toolName: "send_invoice",
      successPattern: /(?:Invoice delivered|Invoice was already delivered)/i,
      nextStatus: "awaiting_outcome",
      requiresAcceptedDelivery: true,
    },
  ],
  schedule_conflict: [
    {
      toolName: "reschedule_calendar_invite",
      successPattern: /rescheduled|Calendar invite sent/i,
      nextStatus: "resolved",
    },
    {
      toolName: "send_calendar_invite",
      successPattern: /^(?:OK:\s*)?Calendar invite sent/i,
      nextStatus: "awaiting_outcome",
    },
  ],
  review: [
    {
      toolName: "send_review_request",
      successPattern: /^(?:OK:\s*)?Review request sent/i,
      nextStatus: "resolved",
    },
  ],
};

/** Relay dispatch (including pending-relay SMS confirm) closes these kinds. */
const RELAY_SENT_KINDS: InboxTaskKind[] = ["confirm_send", "callback_requested"];

const FAILURE_PATTERN =
  /FAILED:|Could not reach|Nothing was sent|Could not find|blocked:|failed:/i;

const DRAFT_OR_CREATE_TOOLS = new Set([
  "create_quote",
  "create_invoice",
  "draft_quote",
  "draft_invoice",
]);

const DOCUMENT_SEND_TOOLS = new Set(["send_quote", "send_invoice"]);

function toolResultText(result: unknown): string {
  return typeof result === "string" ? result : String(result ?? "");
}

function isSuccessfulToolResult(result: string): boolean {
  return result.trim().length > 0 && !FAILURE_PATTERN.test(result);
}

function toolCallMatchesRule(
  tc: SerializedToolCall,
  rule: ToolAdvancementRule,
): boolean {
  if (tc.name !== rule.toolName) return false;
  if (DRAFT_OR_CREATE_TOOLS.has(tc.name)) return false;
  const result = toolResultText(tc.result);
  if (!isSuccessfulToolResult(result) || !rule.successPattern.test(result)) {
    return false;
  }
  if (rule.requiresAcceptedDelivery || DOCUMENT_SEND_TOOLS.has(rule.toolName)) {
    return parseDocumentToolDelivery(result)?.accepted === true;
  }
  return true;
}

/** Map completed task kinds to the allowlisted tool that advanced them. */
export function detectTaskAdvancementsFromTools(
  toolCalls: SerializedToolCall[],
): Map<InboxTaskKind, TaskAdvancement> {
  const advanced = new Map<InboxTaskKind, TaskAdvancement>();

  for (const kind of Object.keys(TOOL_RULES_BY_KIND) as InboxTaskKind[]) {
    const rules = TOOL_RULES_BY_KIND[kind];
    if (!rules) continue;

    for (const tc of toolCalls) {
      const rule = rules.find((r) => toolCallMatchesRule(tc, r));
      if (rule) {
        advanced.set(kind, {
          toolName: rule.toolName,
          nextStatus: rule.nextStatus,
          resultText: toolResultText(tc.result),
        });
        break;
      }
    }
  }

  return advanced;
}

/** @deprecated Use detectTaskAdvancementsFromTools. Tool name only, for existing callers. */
export function detectTaskCompletionsFromTools(
  toolCalls: SerializedToolCall[],
): Map<InboxTaskKind, string> {
  const completions = new Map<InboxTaskKind, string>();
  for (const [kind, advancement] of detectTaskAdvancementsFromTools(toolCalls)) {
    completions.set(kind, advancement.toolName);
  }
  return completions;
}

function metadataCustomerName(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const name = (metadata as Record<string, unknown>).customerName;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function recipientFromSentLine(resultText: string): string | null {
  const match = resultText.match(/sent to\s+(.+?)(?:\.|$)/i);
  return match?.[1]?.trim() || null;
}

function channelForNonDocumentTool(toolName: string): InboxChannel {
  if (
    toolName === "send_calendar_invite" ||
    toolName === "reschedule_calendar_invite"
  ) {
    return "email";
  }
  return "sms";
}

function buildAdvancementReceipt(
  advancement: TaskAdvancement,
  fallbackRecipient: string,
): InboxActionReceipt | null {
  if (DOCUMENT_SEND_TOOLS.has(advancement.toolName)) {
    const parsed = parseDocumentToolDelivery(advancement.resultText);
    if (!parsed?.accepted) return null;
    return buildActionReceipt({
      recipient: parsed.recipient ?? fallbackRecipient,
      channel: parsed.channel,
      amountCents: parsed.amountCents,
      providerActionState: "done",
      externalOutcomeState: "pending",
      entityKind: advancement.toolName === "send_quote" ? "quote" : "invoice",
      delivery: {
        status: parsed.status,
        errorReason: parsed.errorReason,
      },
    });
  }

  // Relay / calendar / review: Village accepted a send. Carrier is unconfirmed.
  return buildActionReceipt({
    recipient: recipientFromSentLine(advancement.resultText) ?? fallbackRecipient,
    channel: channelForNonDocumentTool(advancement.toolName),
    providerActionState: "done",
    externalOutcomeState:
      advancement.nextStatus === "resolved" ? "succeeded" : "pending",
    delivery: { status: "unknown" },
  });
}

export type AutoResolveInboxTaskInput = {
  tenantId: string;
  referencedConversationId?: string | null;
  subjectActorId?: string | null;
  preferredTaskId?: string | null;
  toolCalls?: SerializedToolCall[];
  /** Customer relay dispatched (pending relay or relay_to_customer outcome). */
  relaySent?: boolean;
  source: TaskCompletionSource;
};

async function advanceOneTask(
  tenantId: string,
  taskId: string,
  advancement: TaskAdvancement,
  source: TaskCompletionSource,
  recipient: string,
): Promise<boolean> {
  const receipt = buildAdvancementReceipt(advancement, recipient);
  if (!receipt) return false;

  const result = await transitionInboxTaskWithReceipt({
    tenantId,
    taskId,
    nextStatus: advancement.nextStatus,
    resolvedByActorId: null,
    receipt,
    body: `Needs You item ${advancement.nextStatus === "resolved" ? "completed" : "awaiting outcome"} (${advancement.toolName.replace(/_/g, " ")}).`,
    extraMetadata: {
      autoResolved: true,
      completionTool: advancement.toolName,
      nextStatus: advancement.nextStatus,
      source,
    },
  });
  if (!result.ok) return false;

  logger.info("inbox_task.auto_advanced", {
    tenantId,
    taskId,
    completionTool: advancement.toolName,
    nextStatus: advancement.nextStatus,
    source,
    repaired: result.repaired ?? false,
  });
  return true;
}

function hasTaskIdentity(input: AutoResolveInboxTaskInput): boolean {
  return Boolean(
    input.preferredTaskId || input.referencedConversationId || input.subjectActorId,
  );
}

/** Advance open Needs You tasks whose work was just confirmed. Fail-soft. */
export async function autoResolveInboxTasksOnCompletion(
  input: AutoResolveInboxTaskInput,
): Promise<string[]> {
  try {
    if (!hasTaskIdentity(input)) return [];

    const advancements = detectTaskAdvancementsFromTools(input.toolCalls ?? []);

    if (input.relaySent) {
      for (const kind of RELAY_SENT_KINDS) {
        if (!advancements.has(kind)) {
          advancements.set(kind, {
            toolName: "relay_to_customer",
            nextStatus: "resolved",
            resultText: "",
          });
        }
      }
    }

    if (advancements.size === 0) return [];

    const advancedIds = new Set<string>();

    async function tryAdvanceTask(
      task: { id: string; kind: InboxTaskKind; metadata?: unknown },
      advancement: TaskAdvancement,
    ): Promise<void> {
      if (advancedIds.has(task.id)) return;
      if (!advancements.has(task.kind)) return;
      const next = advancements.get(task.kind) ?? advancement;
      const recipient = metadataCustomerName(task.metadata) ?? "Customer";
      const ok = await advanceOneTask(
        input.tenantId,
        task.id,
        next,
        input.source,
        recipient,
      );
      if (ok) advancedIds.add(task.id);
    }

    if (input.preferredTaskId) {
      const preferred = await prisma.inboxTask.findFirst({
        where: {
          id: input.preferredTaskId,
          tenantId: input.tenantId,
          status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] },
        },
        select: { id: true, kind: true, metadata: true },
      });
      if (preferred) {
        const advancement = advancements.get(preferred.kind);
        if (advancement) {
          await tryAdvanceTask(preferred, advancement);
        }
      }
    }

    if (!input.referencedConversationId && !input.subjectActorId) {
      return [...advancedIds];
    }

    const kinds = [...advancements.keys()];
    const scopedTasks = await prisma.inboxTask.findMany({
      where: {
        tenantId: input.tenantId,
        status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] },
        kind: { in: kinds },
        ...(input.referencedConversationId
          ? { referencedConversationId: input.referencedConversationId }
          : {}),
        ...(input.subjectActorId ? { subjectActorId: input.subjectActorId } : {}),
      },
      select: {
        id: true,
        kind: true,
        metadata: true,
        subjectActorId: true,
      },
    });

    for (const task of scopedTasks) {
      await tryAdvanceTask(task, advancements.get(task.kind)!);
    }

    return [...advancedIds];
  } catch (err) {
    logger.warn("inbox_task.auto_resolve_failed", {
      tenantId: input.tenantId,
      source: input.source,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}
