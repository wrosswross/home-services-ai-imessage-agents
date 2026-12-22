import { z } from "zod";
import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { simplifyLocationLabel } from "@/records/lib/storefront/service-area-display";
import { changeError, type BuiltChange, type ChangeError } from "./result";

// Service area, stored the way the app's profile editor stores it:
// - neighborhood: the one-line area label (Vinny and the dashboard use it)
// - provider_service_locations: the towns the booking page lists
// - service_area_zips: the ZIPs the page header and search markup use
// - service_radius_miles: the "+10 mi" on the page

const ZIP = /^\d{5}$/;

export const serviceAreaSchema = z.object({
  area: z.string().trim().min(1).max(120).describe('The main town or area, e.g. "Decatur, GA".'),
  places: z
    .array(z.string().trim().min(1).max(120))
    .max(20)
    .optional()
    .describe(
      "Every town or neighborhood to list on the page. Replaces the saved list. Omit to keep the saved towns (the area is listed when none are saved).",
    ),
  zips: z
    .array(z.string().regex(ZIP))
    .max(50)
    .optional()
    .describe("5-digit ZIP codes. Replaces the saved list. Omit to keep it."),
  radiusMiles: z
    .number()
    .int()
    .min(0)
    .max(200)
    .nullable()
    .optional()
    .describe("How far they travel, in miles. null clears it. Omit to keep it."),
});

export type ServiceAreaInput = z.infer<typeof serviceAreaSchema>;

const key = (label: string) => simplifyLocationLabel(label).toLowerCase();
// Town labels often hold commas ("Brookhaven, GA"), so they are split with "; ".
const listOrNone = (items: string[], sep = ", ") => (items.length > 0 ? items.join(sep) : "none");

export async function buildServiceAreaChange(
  providerProfileId: string,
  rawInput: unknown,
): Promise<BuiltChange | ChangeError> {
  const parsed = serviceAreaSchema.safeParse(rawInput);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return changeError(
      issue?.path[0] === "zips"
        ? "ZIP codes must be 5 digits."
        : "Give the town or area they work in, like Decatur, GA.",
    );
  }
  const input = parsed.data;

  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      neighborhood: true,
      serviceAreaZips: true,
      serviceRadiusMiles: true,
      serviceLocations: {
        orderBy: { sortOrder: "asc" },
        select: { label: true, placeId: true, latitude: true, longitude: true, zip: true },
      },
    },
  });
  if (!profile) return changeError("Village could not find your business profile.", 404);

  // Omitting places keeps the saved towns ("I travel 20 miles now" must not
  // wipe them). Only a page with no towns yet gets the area as its first one.
  const savedLabels = profile.serviceLocations.map((l) => l.label);
  const wantedPlaces = [
    ...new Set(
      (input.places?.length
        ? input.places
        : savedLabels.length > 0
          ? savedLabels
          : [input.area]
      ).map((p) => p.trim()),
    ),
  ];
  // Keep a saved town's map pin when the owner names the same town again.
  const existingByKey = new Map(profile.serviceLocations.map((loc) => [key(loc.label), loc]));
  const nextLocations = wantedPlaces.map((label, sortOrder) => {
    const kept = existingByKey.get(key(label));
    if (kept) return { ...kept, sortOrder };
    const zip = label.match(/\b\d{5}\b/)?.[0] ?? null;
    return { label, placeId: null, latitude: null, longitude: null, zip, sortOrder };
  });

  const nextZips = input.zips ? [...new Set(input.zips)] : profile.serviceAreaZips;

  const lines: string[] = [];
  const data: Prisma.ProviderProfileUpdateInput = {};

  if ((profile.neighborhood ?? "").trim() !== input.area) {
    data.neighborhood = input.area;
    lines.push(`Area: ${profile.neighborhood?.trim() || "none"} to ${input.area}`);
  }

  const beforeLabels = profile.serviceLocations.map((l) => l.label);
  const afterLabels = nextLocations.map((l) => l.label);
  const locationsChanged = beforeLabels.join("\n") !== afterLabels.join("\n");
  if (locationsChanged) {
    lines.push(
      `Towns on your page: ${listOrNone(beforeLabels, "; ")} to ${listOrNone(afterLabels, "; ")}`,
    );
  }

  if (input.zips && nextZips.join(",") !== profile.serviceAreaZips.join(",")) {
    data.serviceAreaZips = nextZips;
    lines.push(`ZIP codes: ${listOrNone(profile.serviceAreaZips)} to ${listOrNone(nextZips)}`);
  }

  if (input.radiusMiles !== undefined && input.radiusMiles !== profile.serviceRadiusMiles) {
    data.serviceRadiusMiles = input.radiusMiles;
    const label = (miles: number | null) => (miles ? `${miles} miles` : "none");
    lines.push(
      `Travel radius: ${label(profile.serviceRadiusMiles)} to ${label(input.radiusMiles)}`,
    );
  }

  const noChange = lines.length === 0;
  return {
    ok: true,
    lines: noChange ? ["Your service area already matches this."] : lines,
    noChange,
    write: async () => {
      await prisma.$transaction(async (tx) => {
        if (Object.keys(data).length > 0) {
          await tx.providerProfile.update({ where: { id: providerProfileId }, data });
        }
        if (locationsChanged) {
          await tx.providerServiceLocation.deleteMany({ where: { providerProfileId } });
          await tx.providerServiceLocation.createMany({
            data: nextLocations.map((loc) => ({ providerProfileId, ...loc })),
          });
        }
      });
    },
  };
}
