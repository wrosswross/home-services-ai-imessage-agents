/**
 * Catalog-backed line snapshots used by quote-from-selection and Present.
 * Quantity changes keep the catalog link. A field-level override severs
 * only that field.
 */

export type CatalogItemKind = "service" | "package" | "addon" | "subservice" | "plan";

export type CatalogLineSnapshot = {
  kind: CatalogItemKind;
  referenceId: string;
  name: string;
  description: string | null;
  unitPriceCents: number;
  quantity: number;
  unitLabel: string | null;
  parentReferenceId: string | null;
  overrides: {
    name: boolean;
    description: boolean;
    unitPriceCents: boolean;
  };
};

export function snapshotCatalogLine(input: {
  kind: CatalogItemKind;
  referenceId: string;
  catalogName: string;
  catalogDescription?: string | null;
  catalogUnitPriceCents: number;
  catalogUnitLabel?: string | null;
  quantity: number;
  parentReferenceId?: string | null;
  name?: string;
  description?: string | null;
  unitPriceCents?: number;
}): CatalogLineSnapshot {
  const name = input.name ?? input.catalogName;
  const description = input.description ?? input.catalogDescription ?? null;
  const unitPriceCents = input.unitPriceCents ?? input.catalogUnitPriceCents;
  return {
    kind: input.kind,
    referenceId: input.referenceId,
    name,
    description,
    unitPriceCents: Math.round(unitPriceCents),
    quantity: input.quantity,
    unitLabel: input.catalogUnitLabel ?? null,
    parentReferenceId: input.parentReferenceId ?? null,
    overrides: {
      name: name !== input.catalogName,
      description: description !== (input.catalogDescription ?? null),
      unitPriceCents: unitPriceCents !== input.catalogUnitPriceCents,
    },
  };
}

export function snapshotTotalCents(lines: readonly CatalogLineSnapshot[]): number {
  return lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
}
