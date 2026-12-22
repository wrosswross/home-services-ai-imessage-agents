// Needs You items for day requests that don't fit the route:
// "Kim Vo asked for Thursdays. Their street is on your Tuesday loop. Thursday
// adds 25 min of driving." with Allow Thursday and Keep Tuesday. The task
// carries the visit id so the owner's call (from the item or chat) settles the
// right plan and closes the item.

import { Prisma } from "@prisma/client";

import { createInboxTask, resolveInboxTask } from "@/lib/inbox/create-inbox-task";
import { prisma } from "@/lib/prisma";

import { routeRequestTaskCopy } from "./route-copy";

export const ROUTE_REQUEST_TASK_TRIGGER = "route_request";

export type RouteRequestChoice = {
  visitId: string;
  customerName: string;
  allowLabel: string;
  keepLabel: string;
};

export async function fileRouteRequestNeedsYou(input: {
  tenantId: string;
  visitId: string;
  customerName: string;
  requestedWeekday: number;
  currentWeekday: number;
  extraMinutes: number | null;
  conversationId: string;
  customerActorId: string;
}) {
  const copy = routeRequestTaskCopy(input);
  return createInboxTask({
    tenantId: input.tenantId,
    kind: "schedule_conflict",
    title: copy.title,
    preview: copy.preview,
    referencedConversationId: input.conversationId,
    subjectActorId: input.customerActorId,
    metadata: {
      trigger: ROUTE_REQUEST_TASK_TRIGGER,
      visitId: input.visitId,
      customerName: input.customerName,
      requestedWeekday: input.requestedWeekday,
      currentWeekday: input.currentWeekday,
      allowLabel: copy.allowLabel,
      keepLabel: copy.keepLabel,
    },
  });
}

/** The two choices drawn on the Needs You item, read back from its metadata. */
export function parseRouteRequestChoice(metadata: unknown): RouteRequestChoice | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;
  if (m.trigger !== ROUTE_REQUEST_TASK_TRIGGER) return null;
  if (typeof m.visitId !== "string" || typeof m.allowLabel !== "string" || typeof m.keepLabel !== "string") {
    return null;
  }
  return {
    visitId: m.visitId,
    customerName: typeof m.customerName === "string" ? m.customerName : "",
    allowLabel: m.allowLabel,
    keepLabel: m.keepLabel,
  };
}

/**
 * The open day-request items for this business, newest first, narrowed to
 * one visit or to customers whose name matches. The visit id comes from the
 * task, never from a name search over the plans.
 */
export async function findOpenRouteRequestTasks(
  tenantId: string,
  filter: { visitId?: string | null; customerName?: string | null },
): Promise<RouteRequestChoice[]> {
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      status: { in: ["open", "processing"] },
      metadata: { path: ["trigger"], equals: ROUTE_REQUEST_TASK_TRIGGER } as Prisma.JsonFilter,
    },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: { metadata: true },
  });
  const name = filter.customerName?.trim().toLowerCase() ?? "";
  return tasks
    .map((t) => parseRouteRequestChoice(t.metadata))
    .filter((c): c is RouteRequestChoice => c !== null)
    .filter((c) => (filter.visitId ? c.visitId === filter.visitId : true))
    .filter((c) => (name && !filter.visitId ? c.customerName.toLowerCase().includes(name) : true));
}

/** Close the request's open Needs You item once the owner decided. */
export async function resolveRouteRequestNeedsYou(input: {
  tenantId: string;
  visitId: string;
  resolvedByActorId?: string | null;
}): Promise<number> {
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId: input.tenantId,
      status: { in: ["open", "processing"] },
      metadata: { path: ["visitId"], equals: input.visitId } as Prisma.JsonFilter,
    },
    select: { id: true },
  });
  for (const task of tasks) {
    await resolveInboxTask({
      tenantId: input.tenantId,
      taskId: task.id,
      action: "resolve",
      resolvedByActorId: input.resolvedByActorId ?? null,
    });
  }
  return tasks.length;
}
