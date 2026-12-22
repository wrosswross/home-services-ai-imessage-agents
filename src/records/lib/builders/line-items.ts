import type { LineItemType, Prisma } from "@/records/db/client";

type TxClient = Prisma.TransactionClient;

/**
 * A custom (freeform) line item is worth keeping once it has a name. Price
 * is deliberately NOT part of this decision: a labeled $0 line ("Haul away
 * debris: included") is a legitimate free line item, not an empty row. The
 * old `price > 0` check silently dropped those rows on save with no warning.
 */
export function isKeepableCustomLineItem(item: { name: string }): boolean {
  return item.name.trim().length > 0;
}

export type LinkableLineItem = {
  id?: string | null;
  type: string;
  referenceId?: string | null;
  parentLineItemId?: string | null;
};

/** Validates parent/child relationships within a single line-item payload. */
export function validateLineItemParentChildIntegrity(lineItems: LinkableLineItem[]): string | null {
  const ids = new Set(lineItems.map((li) => li.id).filter((id): id is string => Boolean(id)));

  for (const [index, item] of lineItems.entries()) {
    const isSubservice = item.type === "subservice";

    if (isSubservice) {
      if (!item.parentLineItemId) {
        return `lineItems.${index}.parentLineItemId: Subservice lines require a parent`;
      }
      if (!ids.has(item.parentLineItemId)) {
        return `lineItems.${index}.parentLineItemId: Parent line item not found in payload`;
      }
      const parent = lineItems.find((li) => li.id === item.parentLineItemId);
      if (!parent || parent.type !== "service") {
        return `lineItems.${index}.parentLineItemId: Subservice parent must be a service line`;
      }
      continue;
    }

    if (item.parentLineItemId) {
      return `lineItems.${index}.parentLineItemId: Only subservice lines may have a parent`;
    }
  }

  return null;
}

export type BuilderLineItemType =
  | "service"
  | "package"
  | "addon"
  | "custom"
  | "volume"
  | "subservice"
  | "credit";

export type PersistableLineItem = {
  id?: string | null;
  type: BuilderLineItemType;
  referenceId?: string | null;
  name: string;
  description?: string | null;
  unitPriceCents: number;
  quantity: number;
  unitLabel?: string | null;
  parentLineItemId?: string | null;
};

type PersistNestedLineItemsParams = {
  lineItems: PersistableLineItem[];
  toDbType: (type: BuilderLineItemType) => LineItemType;
  quoteId?: string;
  invoiceId?: string;
};

/**
 * Creates line items in two passes so client-side `id` values can be remapped
 * to database ids for `parentLineItemId` on subservice rows.
 */
export async function persistNestedLineItems(
  tx: TxClient,
  params: PersistNestedLineItemsParams,
): Promise<void> {
  const { lineItems, toDbType, quoteId, invoiceId } = params;
  const idMap = new Map<string, string>();

  for (const [sortOrder, item] of lineItems.entries()) {
    if (item.parentLineItemId) continue;

    const lineTotalCents = Math.round(item.unitPriceCents * item.quantity);
    const data = {
      type: toDbType(item.type),
      referenceId: item.referenceId ?? null,
      name: item.name,
      description: item.description ?? null,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      unitLabel: item.unitLabel ?? null,
      lineTotalCents,
      sortOrder,
      parentLineItemId: null as string | null,
      ...(quoteId ? { quoteId } : {}),
      ...(invoiceId ? { invoiceId } : {}),
    };

    if (quoteId) {
      const created = await tx.quoteLineItem.create({
        data: { ...data, quoteId },
        select: { id: true },
      });
      if (item.id) idMap.set(item.id, created.id);
    } else if (invoiceId) {
      const created = await tx.invoiceLineItem.create({
        data: { ...data, invoiceId },
        select: { id: true },
      });
      if (item.id) idMap.set(item.id, created.id);
    }
  }

  for (const [sortOrder, item] of lineItems.entries()) {
    if (!item.parentLineItemId) continue;

    const mappedParentId = idMap.get(item.parentLineItemId) ?? null;
    const lineTotalCents = Math.round(item.unitPriceCents * item.quantity);
    const data = {
      type: toDbType(item.type),
      referenceId: item.referenceId ?? null,
      name: item.name,
      description: item.description ?? null,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      unitLabel: item.unitLabel ?? null,
      lineTotalCents,
      sortOrder,
      parentLineItemId: mappedParentId,
      ...(quoteId ? { quoteId } : {}),
      ...(invoiceId ? { invoiceId } : {}),
    };

    if (quoteId) {
      const created = await tx.quoteLineItem.create({
        data: { ...data, quoteId },
        select: { id: true },
      });
      if (item.id) idMap.set(item.id, created.id);
    } else if (invoiceId) {
      const created = await tx.invoiceLineItem.create({
        data: { ...data, invoiceId },
        select: { id: true },
      });
      if (item.id) idMap.set(item.id, created.id);
    }
  }
}
