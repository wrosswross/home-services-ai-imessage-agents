import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { absoluteUrl, requireWriteScope, withIdempotency } from "@/records/lib/mcp/write-support";
import { weeklyHoursError } from "@/records/lib/booking-page/hours-change";

// Saves the answers from start_business_setup onto the signed-in provider's
// account. It only fills gaps: a name, bio, phone or schedule the provider
// already set is left alone and reported back as skipped, so running setup on
// an existing account never overwrites anything.

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const service = z.object({
  name: z.string().trim().min(1).max(100).describe('Service name, e.g. "Radon test".'),
  basePriceCents: z
    .number()
    .int()
    .min(0)
    .max(100_000_000)
    .describe("Price in cents. For a range, pass the low end and use pricingType starts_at."),
  pricingType: z
    .enum(["flat", "hourly", "per_unit", "starts_at"])
    .optional()
    .describe("flat (default), hourly, per_unit, or starts_at for a price range."),
  unitLabel: z.string().trim().max(30).optional().describe('For per_unit, e.g. "sq ft".'),
  description: z.string().trim().max(300).optional(),
});

const hours = z.object({
  dayOfWeek: z.number().int().min(0).max(6).describe("0 = Sunday ... 6 = Saturday."),
  start: z.string().regex(TIME).describe('24-hour local time, e.g. "09:00".'),
  end: z.string().regex(TIME).describe('24-hour local time, e.g. "18:30".'),
});

export const saveBusinessSetupInputSchema = {
  businessName: z.string().trim().min(1).max(150).optional(),
  about: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe("Short description: specialties and the jobs they take or turn down."),
  services: z.array(service).max(20).optional(),
  serviceAreaCity: z.string().trim().max(100).optional().describe('Town or area, e.g. "Atlanta".'),
  serviceAreaZips: z
    .array(z.string().regex(/^\d{5}$/))
    .max(50)
    .optional()
    .describe("5-digit ZIP codes they work in."),
  weeklyHours: z
    .array(hours)
    .max(28)
    .optional()
    .describe('Usual working hours. "Any time" on a day means 08:00 to 20:00.'),
  phone: z.string().max(20).optional().describe("Business cell number."),
  requestId: z.string().min(8).max(100).optional(),
};

const schema = z.object(saveBusinessSetupInputSchema);
export type SaveBusinessSetupInput = z.infer<typeof schema>;

const timeOfDay = (t: string) => new Date(`1970-01-01T${t}:00.000Z`);
const blank = (v: string | null | undefined) => !v || v.trim() === "";

// Shared with update_hours so both reject the same bad schedules.
export { weeklyHoursError };

/** Answers already validated; phone already normalized to E.164 (or absent). */
export type BusinessSetupAnswers = Omit<SaveBusinessSetupInput, "requestId" | "phone"> & {
  phone?: string | null;
};

/**
 * Fill the gaps in a provider's setup from these answers. Shared by the
 * save_business_setup tool and account creation from a setup draft. Returns
 * null when the profile does not exist.
 */
export async function applyBusinessSetup(
  profileId: string,
  args: BusinessSetupAnswers,
): Promise<{ saved: string[]; skipped: string[] } | null> {
  const phone = args.phone ?? null;
  const profile = await prisma.providerProfile.findUnique({
    where: { id: profileId },
    select: {
      businessName: true,
      bio: true,
      neighborhood: true,
      externalPhone: true,
      serviceAreaZips: true,
      _count: { select: { serviceLocations: true } },
    },
  });
  if (!profile) return null;

  const saved: string[] = [];
  const skipped: string[] = [];
  const profileData: {
    businessName?: string;
    bio?: string;
    neighborhood?: string;
    externalPhone?: string;
    serviceAreaZips?: string[];
  } = {};

  const fill = (
    label: string,
    key: "businessName" | "bio" | "neighborhood" | "externalPhone",
    value: string | null | undefined,
  ) => {
    if (!value) return;
    if (blank(profile[key])) {
      profileData[key] = value;
      saved.push(label);
    } else if (profile[key] !== value) {
      skipped.push(`${label} (already set to "${profile[key]}")`);
    }
  };
  fill("business name", "businessName", args.businessName);
  fill("about", "bio", args.about);
  fill("service area", "neighborhood", args.serviceAreaCity);
  fill("business phone", "externalPhone", phone);

  const newZips = (args.serviceAreaZips ?? []).filter(
    (zip) => !profile.serviceAreaZips.includes(zip),
  );
  if (newZips.length > 0) {
    profileData.serviceAreaZips = [...profile.serviceAreaZips, ...new Set(newZips)];
    saved.push(`service ZIPs ${[...new Set(newZips)].join(", ")}`);
  }

  const existingServices = args.services?.length
    ? await prisma.providerService.findMany({
        where: { providerProfileId: profileId, deletedAt: null },
        select: { name: true, sortOrder: true },
      })
    : [];
  const taken = new Set(existingServices.map((s) => s.name.trim().toLowerCase()));
  let nextSort = existingServices.reduce((max, s) => Math.max(max, s.sortOrder + 1), 0);
  const servicesToAdd: NonNullable<SaveBusinessSetupInput["services"]> = [];
  for (const s of args.services ?? []) {
    const key = s.name.toLowerCase();
    if (taken.has(key)) {
      skipped.push(`service "${s.name}" (already on your menu)`);
      continue;
    }
    taken.add(key);
    servicesToAdd.push(s);
  }

  // The booking page lists towns from provider_service_locations, not the
  // neighborhood label, so a first area also becomes the page's first town.
  const city = args.serviceAreaCity?.trim();
  const addTown = Boolean(city) && (profile._count?.serviceLocations ?? 0) === 0;

  let writeHours = false;
  if (args.weeklyHours?.length) {
    const hasSchedule = await prisma.availability.count({
      where: { providerProfileId: profileId },
    });
    if (hasSchedule > 0)
      skipped.push("hours (you already have a schedule; use update_hours to change it)");
    else writeHours = true;
  }

  await prisma.$transaction(async (tx) => {
    if (Object.keys(profileData).length > 0) {
      await tx.providerProfile.update({ where: { id: profileId }, data: profileData });
    }
    for (const s of servicesToAdd) {
      await tx.providerService.create({
        data: {
          providerProfileId: profileId,
          name: s.name,
          pricingType: s.pricingType ?? "flat",
          basePriceCents: s.basePriceCents,
          unitLabel: s.unitLabel ?? null,
          description: s.description ?? null,
          sortOrder: nextSort++,
        },
      });
    }
    if (addTown && city) {
      await tx.providerServiceLocation.create({
        data: {
          providerProfileId: profileId,
          label: city.slice(0, 120),
          zip: args.serviceAreaZips?.[0] ?? null,
          sortOrder: 0,
        },
      });
    }
    if (writeHours && args.weeklyHours) {
      await tx.availability.createMany({
        data: args.weeklyHours.map((slot) => ({
          providerProfileId: profileId,
          dayOfWeek: slot.dayOfWeek,
          date: null,
          startTime: timeOfDay(slot.start),
          endTime: timeOfDay(slot.end),
          isActive: true,
          bufferMinutes: 15,
        })),
      });
    }
  });

  for (const s of servicesToAdd) saved.push(`service "${s.name}"`);
  if (addTown && city) saved.push(`"${city}" listed on your booking page`);
  if (writeHours) saved.push("weekly hours");

  return { saved, skipped };
}

export async function saveBusinessSetup(ctx: McpContext, rawArgs: SaveBusinessSetupInput) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  const args = schema.parse(rawArgs);

  let phone: string | null = null;
  if (args.phone) {
    phone = tryNormalizePhoneStrict(args.phone);
    if (!phone) return mcpError("That phone number doesn't look valid. Check it and try again.");
  }
  if (args.weeklyHours?.length) {
    const bad = weeklyHoursError(args.weeklyHours);
    if (bad) return mcpError(bad);
  }

  return withIdempotency(ctx, "save_business_setup", args.requestId, async () => {
    ctx.audit = { entityType: "provider_profile", entityId: ctx.providerProfileId };
    const result = await applyBusinessSetup(ctx.providerProfileId, { ...args, phone });
    if (!result) return mcpError("Village could not find your business profile.");
    const { saved, skipped } = result;

    return mcpSuccess({
      summary: saved.length
        ? `Saved to Village: ${saved.join("; ")}.${skipped.length ? ` Left as is: ${skipped.join("; ")}.` : ""}`
        : `Nothing new to save.${skipped.length ? ` Left as is: ${skipped.join("; ")}.` : ""}`,
      saved,
      skipped,
      reviewUrl: absoluteUrl("/settings"),
    });
  });
}
