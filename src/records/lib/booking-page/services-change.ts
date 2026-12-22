import { z } from "zod";
import type { PricingType } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import { PRICE_MAX_CENTS, PRICE_MIN_CENTS } from "@/records/lib/validations/provider-service";
import { priceLabel } from "./format";
import { changeError, type BuiltChange, type ChangeError } from "./result";

// Add, rename, reprice and remove services from Claude or a text to Vinny.
// Same rules as the services API: integer cents, $1 minimum (a "starts at"
// price of 0 means quote only), per-unit needs a unit, and a service with
// booking or quote history is archived instead of deleted.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pricingType = z.enum(["flat", "hourly", "per_unit", "starts_at"]);
const price = z.number().int().min(0).max(PRICE_MAX_CENTS);
const name = z.string().trim().min(1).max(100);
const serviceRef = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe("The service's id, or its current name.");

export const serviceChangeSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    name,
    priceCents: price.describe("Price in cents, e.g. $150 is 15000."),
    pricingType: pricingType.optional().describe("flat (default), hourly, per_unit, or starts_at."),
    unitLabel: z.string().trim().max(30).optional().describe('For per_unit, e.g. "sq ft".'),
    description: z.string().trim().max(300).optional(),
  }),
  z.object({
    action: z.literal("update"),
    service: serviceRef,
    name: name.optional().describe("New name, to rename it."),
    priceCents: price.optional(),
    pricingType: pricingType.optional(),
    unitLabel: z.string().trim().max(30).optional(),
    description: z.string().trim().max(300).optional(),
  }),
  z.object({ action: z.literal("remove"), service: serviceRef }),
]);

export const serviceChangesSchema = z.array(serviceChangeSchema).min(1).max(20);

export type ServiceChange = z.infer<typeof serviceChangeSchema>;

type ServiceRow = {
  id: string;
  name: string;
  pricingType: PricingType;
  basePriceCents: number;
  unitLabel: string | null;
  description: string | null;
  sortOrder: number;
};

function priceProblem(
  label: string,
  cents: number,
  type: PricingType,
  unit: string | null,
): string | null {
  if (type !== "starts_at" && cents < PRICE_MIN_CENTS) {
    return `${label}: the lowest price is $1. For "call for a quote", use pricingType starts_at with price 0.`;
  }
  if (type === "per_unit" && !unit?.trim()) {
    return `${label}: a per-unit price needs a unit, like "sq ft" or "bag".`;
  }
  return null;
}

function findService(rows: ServiceRow[], ref: string): ServiceRow | ChangeError {
  if (UUID.test(ref)) {
    const byId = rows.find((r) => r.id === ref);
    if (byId) return byId;
  }
  const matches = rows.filter((r) => r.name.trim().toLowerCase() === ref.trim().toLowerCase());
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    return changeError(`More than one service is called "${ref}". Use its id instead.`);
  }
  const names = rows.map((r) => r.name).join(", ");
  return changeError(
    names
      ? `No service called "${ref}". Your services are: ${names}.`
      : `No service called "${ref}". Your menu is empty.`,
    404,
  );
}

const isError = (v: unknown): v is ChangeError =>
  typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false;

export async function buildServiceChanges(
  providerProfileId: string,
  rawChanges: unknown,
): Promise<BuiltChange | ChangeError> {
  const parsed = serviceChangesSchema.safeParse(rawChanges);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return changeError(
      `Check the service changes: ${issue?.path.join(".") || "input"} ${issue?.message ?? "is not valid"}.`,
    );
  }
  const changes = parsed.data;

  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      tier: true,
      planSource: true,
      user: { select: { isStudent: true, studentStatusVerified: true } },
    },
  });
  if (!profile) return changeError("Village could not find your business profile.", 404);
  if (
    !hasProviderPlanFeature(
      {
        tier: profile.tier,
        planSource: profile.planSource,
        isStudent: profile.user?.isStudent ?? null,
        studentStatusVerified: profile.user?.studentStatusVerified ?? null,
      },
      "services",
    )
  ) {
    return changeError("Your plan doesn't include editing services.", 403);
  }

  // Archived services are gone from the menu; hidden ones can still be edited.
  const rows: ServiceRow[] = await prisma.providerService.findMany({
    where: { providerProfileId, deletedAt: null },
    select: {
      id: true,
      name: true,
      pricingType: true,
      basePriceCents: true,
      unitLabel: true,
      description: true,
      sortOrder: true,
    },
    orderBy: { sortOrder: "asc" },
  });

  const lines: string[] = [];
  const adds: Array<Omit<ServiceRow, "id">> = [];
  const updates: Array<{ id: string; data: Partial<Omit<ServiceRow, "id" | "sortOrder">> }> = [];
  const removes: ServiceRow[] = [];
  const touched = new Set<string>();
  const takenNames = new Set(rows.map((r) => r.name.trim().toLowerCase()));
  let nextSort = rows.reduce((max, r) => Math.max(max, r.sortOrder + 1), 0);

  for (const change of changes) {
    if (change.action === "add") {
      const key = change.name.toLowerCase();
      if (takenNames.has(key)) {
        return changeError(
          `"${change.name}" is already on your menu. Update it instead of adding it.`,
        );
      }
      const type = change.pricingType ?? "flat";
      const unit = change.unitLabel?.trim() || null;
      const problem = priceProblem(change.name, change.priceCents, type, unit);
      if (problem) return changeError(problem);
      takenNames.add(key);
      adds.push({
        name: change.name,
        pricingType: type,
        basePriceCents: change.priceCents,
        unitLabel: unit,
        description: change.description?.trim() || null,
        sortOrder: nextSort++,
      });
      lines.push(`Add ${change.name}, ${priceLabel(change.priceCents, type, unit)}`);
      continue;
    }

    const found = findService(rows, change.service);
    if (isError(found)) return found;
    if (touched.has(found.id)) {
      return changeError(`"${found.name}" is listed twice. Put all of its changes in one item.`);
    }
    touched.add(found.id);

    if (change.action === "remove") {
      removes.push(found);
      lines.push(`Remove ${found.name}`);
      continue;
    }

    const data: Partial<Omit<ServiceRow, "id" | "sortOrder">> = {};
    const newName = change.name?.trim();
    if (newName && newName !== found.name) {
      const key = newName.toLowerCase();
      if (key !== found.name.trim().toLowerCase() && takenNames.has(key)) {
        return changeError(`Another service is already called "${newName}".`);
      }
      takenNames.add(key);
      data.name = newName;
      lines.push(`Rename ${found.name} to ${newName}`);
    }

    const type = change.pricingType ?? found.pricingType;
    const cents = change.priceCents ?? found.basePriceCents;
    const unit = change.unitLabel !== undefined ? change.unitLabel.trim() || null : found.unitLabel;
    if (
      type !== found.pricingType ||
      cents !== found.basePriceCents ||
      (unit ?? null) !== (found.unitLabel ?? null)
    ) {
      const problem = priceProblem(newName || found.name, cents, type, unit);
      if (problem) return changeError(problem);
      if (type !== found.pricingType) data.pricingType = type;
      if (cents !== found.basePriceCents) data.basePriceCents = cents;
      if ((unit ?? null) !== (found.unitLabel ?? null)) data.unitLabel = unit;
      lines.push(
        `${newName || found.name}: ${priceLabel(found.basePriceCents, found.pricingType, found.unitLabel)} to ${priceLabel(cents, type, unit)}`,
      );
    }

    if (change.description !== undefined) {
      const next = change.description.trim() || null;
      if (next !== (found.description ?? null)) {
        data.description = next;
        lines.push(`${newName || found.name}: new description`);
      }
    }

    if (Object.keys(data).length > 0) updates.push({ id: found.id, data });
  }

  return {
    ok: true,
    lines: lines.length > 0 ? lines : ["Your services already match this."],
    noChange: adds.length + updates.length + removes.length === 0,
    write: async () => {
      await prisma.$transaction(async (tx) => {
        for (const add of adds) {
          await tx.providerService.create({
            data: { providerProfileId, ...add, isActive: true },
          });
        }
        for (const update of updates) {
          // Scoped by provider so a stale id can never touch another business.
          await tx.providerService.updateMany({
            where: { id: update.id, providerProfileId },
            data: update.data,
          });
        }
        for (const service of removes) {
          const [bookings, quoteLines] = await Promise.all([
            tx.booking.count({ where: { providerServiceId: service.id } }),
            tx.quoteLineItem.count({
              where: { type: "service", referenceId: service.id, quote: { providerProfileId } },
            }),
          ]);
          if (bookings > 0 || quoteLines > 0) {
            await tx.providerService.updateMany({
              where: { id: service.id, providerProfileId },
              data: { isActive: false, deletedAt: new Date() },
            });
          } else {
            await tx.providerService.deleteMany({ where: { id: service.id, providerProfileId } });
          }
        }
      });
    },
  };
}
