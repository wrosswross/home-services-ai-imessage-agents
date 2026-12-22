import { randomUUID } from "node:crypto";

import { ensureProviderActorForTenant } from "@/lib/identity/ensure-provider-actor";
import { inngest } from "@/lib/inngest";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { composeDelegateBody } from "@/lib/inbox/compose-delegate-body";
import { buildInboxDelegateContext } from "@/lib/inbox/delegate-context";
import { resolveProviderThread } from "@/lib/inbox/resolve-provider-thread";
import {
  clipEventSummary,
  mirrorDelegateConversationEvent,
  recordTaskEvent,
} from "@/lib/inbox/task-events";
import {
  InboxDelegateRequestSchema,
  InboxDelegateResponseSchema,
  type InboxQuickAction,
} from "@/lib/inbox/types";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const IDEMPOTENCY_WINDOW_MS = 30_000;
const idempotencyCache = new Map<string, { delegateId: string; createdAt: number }>();

function isValidDelegatePayload(input: {
  quickAction?: InboxQuickAction;
  message?: string;
  taskId?: string;
}): boolean {
  const message = input.message?.trim();
  const hasMessage = Boolean(message && message.length > 0);
  const hasAction = Boolean(input.quickAction && input.quickAction !== "custom");
  // A Needs You item on its own is enough: "handle this for me".
  return hasMessage || hasAction || Boolean(input.taskId);
}

function pruneIdempotencyCache() {
  const now = Date.now();
  for (const [key, value] of idempotencyCache.entries()) {
    if (now - value.createdAt > IDEMPOTENCY_WINDOW_MS) {
      idempotencyCache.delete(key);
    }
  }
}

export async function POST(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => null);
  const parsed = InboxDelegateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  if (!isValidDelegatePayload(parsed.data)) {
    return Response.json(
      { error: "Provide a quick action or message" },
      { status: 400 },
    );
  }

  const foundActor = await prisma.actor.findFirst({
    where: {
      tenantId: auth.tenantId,
      kind: "provider",
    },
    select: { id: true },
  });
  // Provisioning can stop before the actor exists; heal instead of refusing.
  const healedActorId = foundActor ? null : await ensureProviderActorForTenant(auth.tenantId);
  const providerActor = foundActor ?? (healedActorId ? { id: healedActorId } : null);
  if (!providerActor) {
    return Response.json(
      { error: "Provider actor not found for tenant" },
      { status: 404 },
    );
  }

  const providerThreadId =
    parsed.data.providerThreadId ??
    (await resolveProviderThread({
      tenantId: auth.tenantId,
      providerActorId: providerActor.id,
    }));

  if (!providerThreadId) {
    return Response.json(
      { error: "No active provider thread, text Village first to initialize it" },
      { status: 409 },
    );
  }

  if (parsed.data.referencedConversationId) {
    const referenced = await prisma.conversation.findFirst({
      where: {
        id: parsed.data.referencedConversationId,
        tenantId: auth.tenantId,
        mode: { in: ["homeowner_dm", "customer_group", "crew_dm", "team_group"] },
      },
      select: {
        id: true,
        mode: true,
        participants: {
          where: {
            removedAt: null,
            ...(parsed.data.customerActorId
              ? { actorId: parsed.data.customerActorId }
              : {
                  role: {
                    in: ["homeowner", "crew"],
                  },
                }),
          },
          take: 1,
          select: { actorId: true },
        },
      },
    });

    if (!referenced) {
      return Response.json({ error: "Referenced thread not found" }, { status: 404 });
    }

    if (parsed.data.customerActorId && referenced.participants.length === 0) {
      return Response.json(
        { error: "customerActorId is not a participant on referenced thread" },
        { status: 400 },
      );
    }
  }

  if (parsed.data.quickAction === "confirm_pending" && !providerThreadId) {
    return Response.json(
      { error: "confirm_pending requires providerThreadId" },
      { status: 400 },
    );
  }

  const idempotencyKey = req.headers.get("Idempotency-Key")?.trim() || null;
  if (idempotencyKey) {
    pruneIdempotencyCache();
    const cacheKey = `${auth.tenantId}:${idempotencyKey}`;
    const existing = idempotencyCache.get(cacheKey);
    if (existing && Date.now() - existing.createdAt <= IDEMPOTENCY_WINDOW_MS) {
      return Response.json(
        {
          error: "Duplicate delegate request",
          delegateId: existing.delegateId,
          status: "duplicate",
        },
        { status: 409 },
      );
    }
  }

  const inboxContext = await buildInboxDelegateContext({
    tenantId: auth.tenantId,
    providerThreadId,
    referencedConversationId: parsed.data.referencedConversationId,
    customerActorId: parsed.data.customerActorId,
    quickAction: parsed.data.quickAction,
  });

  // Tell Vinny what the Needs You item actually says, not only the action.
  const task = parsed.data.taskId
    ? await prisma.inboxTask.findFirst({
        where: { id: parsed.data.taskId, tenantId: auth.tenantId },
        select: { title: true, preview: true },
      })
    : null;

  const composedBody = composeDelegateBody({
    quickAction: parsed.data.quickAction,
    message: parsed.data.message,
    contactDisplayName: inboxContext.contactDisplayName,
    channel: inboxContext.channel ?? "sms",
    contactKind: inboxContext.contactKind,
    task,
  });

  const delegateId = randomUUID();

  // Persist the ask before queueing so it survives refresh and worker outages.
  if (parsed.data.taskId) {
    await recordTaskEvent({
      tenantId: auth.tenantId,
      taskId: parsed.data.taskId,
      kind: "provider_request",
      body: composedBody,
      delegateId,
      metadata: { quickAction: parsed.data.quickAction ?? null },
    });
  }
  if (parsed.data.referencedConversationId) {
    await mirrorDelegateConversationEvent({
      tenantId: auth.tenantId,
      conversationId: parsed.data.referencedConversationId,
      customerActorId: parsed.data.customerActorId ?? null,
      summary: `Provider asked Village: ${clipEventSummary(composedBody)}`,
      delegateId,
      taskId: parsed.data.taskId ?? null,
    });
  }

  try {
    await inngest.send({
      name: "comms/inbox.delegate",
      data: {
        delegateId,
        tenantId: auth.tenantId,
        providerActorId: providerActor.id,
        providerThreadId,
        referencedConversationId: parsed.data.referencedConversationId,
        customerActorId: parsed.data.customerActorId,
        quickAction: parsed.data.quickAction,
        composedBody,
        inboxContext,
        taskId: parsed.data.taskId,
      },
    });
  } catch (err) {
    const causeCode =
      err instanceof Error && typeof err.cause === "object" && err.cause !== null
        ? (err.cause as { code?: string }).code
        : undefined;
    const unavailable =
      causeCode === "ECONNREFUSED" ||
      (err instanceof Error && err.message.toLowerCase().includes("fetch failed"));

    if (parsed.data.taskId) {
      await recordTaskEvent({
        tenantId: auth.tenantId,
        taskId: parsed.data.taskId,
        kind: "village_error",
        body: "Could not reach the background worker. This request was not processed.",
        delegateId,
      });
    }

    return Response.json(
      {
        error: unavailable
          ? "Background worker unavailable. Run pnpm inngest:dev in a second terminal."
          : "Could not queue delegate request. Try again.",
      },
      { status: 503 },
    );
  }

  if (idempotencyKey) {
    idempotencyCache.set(`${auth.tenantId}:${idempotencyKey}`, {
      delegateId,
      createdAt: Date.now(),
    });
  }

  return Response.json(
    InboxDelegateResponseSchema.parse({
      delegateId,
      status: "queued",
    }),
    { status: 202 },
  );
}
