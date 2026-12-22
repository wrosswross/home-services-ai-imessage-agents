// Read-only tenant-scoped Activity over comms.conversation_events.
// Never writes public.*. Village owns domain ranking; this is a raw feed.

import type { Prisma } from "@prisma/client";

import type { InboxActivityEntityKind, InboxActivityItem } from "@/lib/inbox/types";
import { prisma } from "@/lib/prisma";

export type ListEntityActivityInput = {
  tenantId: string;
  customerActorId?: string;
  entityKind?: InboxActivityEntityKind;
  entityId?: string;
  limit?: number;
};

export type ListEntityActivityResult =
  | { ok: true; items: InboxActivityItem[] }
  | { ok: false; reason: "customer_or_entity_required" };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function eventMatchesEntity(
  metadata: unknown,
  entityKind: InboxActivityEntityKind,
  entityId: string,
): boolean {
  const meta = asRecord(metadata);
  if (!meta) return false;
  if (meta.entityKind === entityKind && meta.entityId === entityId) return true;
  if (entityKind === "quote" && meta.quoteId === entityId) return true;
  if (entityKind === "invoice" && meta.invoiceId === entityId) return true;
  if (entityKind === "booking" && meta.bookingId === entityId) return true;
  return false;
}

export function entityRefFromMetadata(metadata: unknown): {
  entityKind: InboxActivityEntityKind | null;
  entityId: string | null;
} {
  const meta = asRecord(metadata);
  if (!meta) return { entityKind: null, entityId: null };

  if (
    (meta.entityKind === "quote" ||
      meta.entityKind === "invoice" ||
      meta.entityKind === "booking") &&
    typeof meta.entityId === "string"
  ) {
    return { entityKind: meta.entityKind, entityId: meta.entityId };
  }
  if (typeof meta.quoteId === "string") {
    return { entityKind: "quote", entityId: meta.quoteId };
  }
  if (typeof meta.invoiceId === "string") {
    return { entityKind: "invoice", entityId: meta.invoiceId };
  }
  if (typeof meta.bookingId === "string") {
    return { entityKind: "booking", entityId: meta.bookingId };
  }
  return { entityKind: null, entityId: null };
}

/** Postgres JSON-path filter. Does not scan a tenant-wide latest-N window. */
export function entityMetadataWhere(
  entityKind: InboxActivityEntityKind,
  entityId: string,
): Prisma.ConversationEventWhereInput {
  const alias =
    entityKind === "quote"
      ? "quoteId"
      : entityKind === "invoice"
        ? "invoiceId"
        : "bookingId";

  return {
    OR: [
      {
        AND: [
          { metadata: { path: ["entityKind"], equals: entityKind } },
          { metadata: { path: ["entityId"], equals: entityId } },
        ],
      },
      { metadata: { path: [alias], equals: entityId } },
    ],
  };
}

/** Tenant-scoped conversation_events by customer and/or entity kind/id. */
export async function listEntityActivity(
  input: ListEntityActivityInput,
): Promise<ListEntityActivityResult> {
  const hasCustomer = Boolean(input.customerActorId);
  const hasEntity = Boolean(input.entityKind && input.entityId);
  if (!hasCustomer && !hasEntity) {
    return { ok: false, reason: "customer_or_entity_required" };
  }

  const limit = input.limit ?? 30;
  const rows = await prisma.conversationEvent.findMany({
    where: {
      tenantId: input.tenantId,
      ...(input.customerActorId ? { customerActorId: input.customerActorId } : {}),
      ...(hasEntity
        ? entityMetadataWhere(input.entityKind!, input.entityId!)
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      conversationId: true,
      customerActorId: true,
      kind: true,
      summary: true,
      metadata: true,
      createdAt: true,
    },
  });

  return {
    ok: true,
    items: rows.map((row) => {
      const entity = entityRefFromMetadata(row.metadata);
      return {
        id: row.id,
        conversationId: row.conversationId,
        customerActorId: row.customerActorId,
        kind: row.kind,
        summary: row.summary,
        entityKind: entity.entityKind,
        entityId: entity.entityId,
        createdAt: row.createdAt.toISOString(),
      };
    }),
  };
}
