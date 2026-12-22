import { z } from "zod";
import {
  computeJobTotals,
  effectiveQuantity,
  type ServiceEconomicsInput,
  type SubserviceSelection,
} from "@/records/lib/services/service-economics";

export const subserviceSelectionInputSchema = z.object({
  subserviceId: z.string().uuid(),
  quantity: z.number().positive().max(10_000),
});

export const subserviceSelectionsSchema = z.array(subserviceSelectionInputSchema).max(20);

export type SubserviceSelectionInput = z.infer<typeof subserviceSelectionInputSchema>;

export type EconomicsEntity = {
  pricingType: "flat" | "hourly" | "per_unit" | "starts_at";
  basePriceCents: number;
  unitLabel?: string | null;
  minimumQuantity?: number | null;
  estimatedDurationMin?: number | null;
  durationPerUnitMin?: number | null;
  defaultCostCents?: number | null;
};

export type SubserviceEntity = EconomicsEntity & {
  id: string;
  name: string;
};

export function toServiceEconomicsInput(entity: EconomicsEntity): ServiceEconomicsInput {
  return {
    pricingType: entity.pricingType === "starts_at" ? "flat" : entity.pricingType,
    basePriceCents: entity.basePriceCents,
    unitLabel: entity.unitLabel,
    minimumQuantity: entity.minimumQuantity,
    estimatedDurationMin: entity.estimatedDurationMin,
    durationPerUnitMin: entity.durationPerUnitMin,
    defaultCostCents: entity.defaultCostCents,
  };
}

/** Parent service quantity for job-total math (flat/starts_at → 1). */
export function parentServiceQuantity(
  pricingType: EconomicsEntity["pricingType"],
  minimumQuantity?: number | null,
): number {
  if (pricingType === "flat" || pricingType === "starts_at") return 1;
  return minimumQuantity ?? 1;
}

export type ResolvedBookingEconomics = {
  durationMin: number;
  priceCents: number;
  rows: Array<{ subserviceId: string; quantity: number }>;
};

export function resolveLegacySubserviceNames(
  names: string[],
  subservices: SubserviceEntity[],
): { ok: true; selections: SubserviceSelectionInput[] } | { ok: false; error: string } {
  const byName = new Map(subservices.map((s) => [s.name.trim().toLowerCase(), s.id]));
  const selections: SubserviceSelectionInput[] = [];
  for (const raw of names) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const id = byName.get(key);
    if (!id) {
      return {
        ok: false,
        error: `Unknown subservice: "${raw.trim()}"`,
      };
    }
    selections.push({ subserviceId: id, quantity: 1 });
  }
  return { ok: true, selections };
}

/** Merge structured selections with legacy name-only subservices (deduped by id). */
export function mergeSubserviceInputs(
  structured: SubserviceSelectionInput[] | undefined,
  legacyNames: string[] | undefined,
  subservices: SubserviceEntity[],
): { ok: true; selections: SubserviceSelectionInput[] } | { ok: false; error: string } {
  const base = structured ?? [];
  if (!legacyNames?.length) {
    return { ok: true, selections: base };
  }
  const legacy = resolveLegacySubserviceNames(legacyNames, subservices);
  if (!legacy.ok) return legacy;

  const byId = new Map<string, SubserviceSelectionInput>();
  for (const sel of [...base, ...legacy.selections]) {
    const prev = byId.get(sel.subserviceId);
    if (prev) {
      byId.set(sel.subserviceId, {
        subserviceId: sel.subserviceId,
        quantity: Math.max(prev.quantity, sel.quantity),
      });
    } else {
      byId.set(sel.subserviceId, sel);
    }
  }
  return { ok: true, selections: [...byId.values()] };
}

export function resolveBookingEconomics(
  parentService: EconomicsEntity,
  selections: SubserviceSelectionInput[],
  subservices: SubserviceEntity[],
  overrides?: {
    durationMin?: number;
    priceCents?: number;
    parentQuantity?: number;
  },
): { ok: true; result: ResolvedBookingEconomics } | { ok: false; error: string } {
  const byId = new Map(subservices.map((s) => [s.id, s]));

  for (const sel of selections) {
    if (!byId.has(sel.subserviceId)) {
      return {
        ok: false,
        error: "One or more subservices do not belong to this service",
      };
    }
  }

  const parentQty =
    overrides?.parentQuantity ??
    parentServiceQuantity(parentService.pricingType, parentService.minimumQuantity);
  const subSelections: SubserviceSelection[] = selections.map((sel) => ({
    subservice: toServiceEconomicsInput(byId.get(sel.subserviceId)!),
    quantity: sel.quantity,
  }));

  const totals = computeJobTotals(toServiceEconomicsInput(parentService), parentQty, subSelections);

  const rows = selections.map((sel) => ({
    subserviceId: sel.subserviceId,
    quantity: effectiveQuantity(sel.quantity, byId.get(sel.subserviceId)!.minimumQuantity),
  }));

  const durationMin = overrides?.durationMin ?? (totals.durationMin > 0 ? totals.durationMin : 60);

  return {
    ok: true,
    result: {
      durationMin,
      priceCents: overrides?.priceCents ?? totals.priceCents,
      rows,
    },
  };
}

/** Build selections from accepted quote subservice line items. */
export function subserviceSelectionsFromQuoteLineItems(
  lineItems: Array<{
    type: string;
    referenceId: string | null;
    quantity: number;
  }>,
): SubserviceSelectionInput[] {
  return lineItems
    .filter((li) => li.type === "subservice" && li.referenceId)
    .map((li) => ({
      subserviceId: li.referenceId!,
      quantity: li.quantity,
    }));
}

export function bookingSubserviceCreateData(
  rows: Array<{ subserviceId: string; quantity: number }>,
) {
  return rows.map((row) => ({
    subserviceId: row.subserviceId,
    quantity: row.quantity,
  }));
}

/** Replace all BookingSubservice rows for a booking (edit / reschedule flows). */
export async function syncBookingSubservices(
  tx: {
    bookingSubservice: {
      deleteMany: (args: { where: { bookingId: string } }) => Promise<unknown>;
      createMany: (args: {
        data: Array<{ bookingId: string; subserviceId: string; quantity: number }>;
      }) => Promise<unknown>;
    };
  },
  bookingId: string,
  rows: Array<{ subserviceId: string; quantity: number }>,
): Promise<void> {
  await tx.bookingSubservice.deleteMany({ where: { bookingId } });
  if (rows.length === 0) return;
  await tx.bookingSubservice.createMany({
    data: rows.map((row) => ({
      bookingId,
      subserviceId: row.subserviceId,
      quantity: row.quantity,
    })),
  });
}
