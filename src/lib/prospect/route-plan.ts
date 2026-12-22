// Prospect route planning: resolve up to 5 stops, get drive times from Google,
// pick the order (route-optimizer.ts), store the plan for its map image.

import { randomBytes } from "node:crypto";

import type { ProviderSignupDraft } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  computeDriveMatrix,
  computeRoutePolyline,
  resolveAddress,
  type LatLng,
} from "@/lib/prospect/google";
import { matchCustomerByLabel, nameTokens } from "@/lib/prospect/customer-match";
import {
  MAX_STOP_DISTANCE_KM,
  describeStopProblems,
  distanceKm,
  townOf,
  withArea,
  type ResolvedStop,
  type StopProblem,
} from "@/lib/prospect/route-stops";
import {
  bestOrder,
  buildGoogleMapsDirectionsUrl,
  formatClock,
  formatDuration,
  metersToMiles,
  parseClock,
  simulateOrder,
  type OptimizerStop,
} from "@/lib/prospect/route-optimizer";

export const MAX_ROUTE_STOPS = 5;
export const MAX_ROUTE_PLANS_PER_DAY = 5;
export const DEFAULT_SERVICE_MINUTES = 45;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RouteStopInput = {
  /** What they called it: "Dana", "the church on Ponce". */
  label: string;
  /** Address or place description. Omit when label is a known customer. */
  address?: string;
  /** "HH:MM" 24h. */
  arriveAfter?: string;
  arriveBefore?: string;
  serviceMinutes?: number;
};

export type PlannedStop = {
  label: string;
  address: string;
  point: LatLng;
  phone: string | null;
  etaMinutes: number;
  serviceMinutes: number;
  arriveAfterMinutes: number | null;
  arriveBeforeMinutes: number | null;
  late: boolean;
};

export type RoutePlan = {
  homeBase: { address: string; point: LatLng };
  startMinutes: number;
  stops: PlannedStop[];
  driveSeconds: number;
  driveMeters: number;
  givenOrderDriveSeconds: number;
  givenOrderDriveMeters: number;
  returnHome: boolean;
  polyline: string | null;
  mapsUrl: string;
};

// ─── Orchestration ───────────────────────────────────────────────────────────

export class RoutePlanError extends Error {}

/** Where to look for a bare street address: their service area, else their home base's town. */
function areaHint(draft: ProviderSignupDraft): string | null {
  return draft.serviceArea?.trim() || townOf(draft.homeBaseAddress);
}

export class RoutePlanNeedsInfo extends RoutePlanError {}

/** "the Hendersons" -> "Hendersons", "church on Ponce" -> "Church on Ponce". */
export function customerNameFromLabel(label: string): string {
  const name = label.trim().replace(/^the\s+/i, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Save a stop they gave an address for, so the name works next time and carries over at signup. */
async function rememberStop(draftId: string, label: string, stop: ResolvedStop): Promise<void> {
  const known = await prisma.prospectCustomer.findMany({
    where: { draftId },
    select: { name: true },
  });
  if (matchCustomerByLabel(label, known) !== null) return;
  await prisma.prospectCustomer.create({
    data: {
      draftId,
      name: customerNameFromLabel(label),
      rawAddress: stop.address,
      address: stop.address,
      lat: stop.point.lat,
      lng: stop.point.lng,
      source: "route",
      notes: "Added from a route",
    },
  });
}

async function resolveStop(
  draft: ProviderSignupDraft,
  stop: RouteStopInput,
  customers: Array<{ name: string; address: string | null; lat: number | null; lng: number | null; phone: string | null }>,
): Promise<ResolvedStop | StopProblem> {
  if (!stop.address) {
    const match = matchCustomerByLabel(stop.label, customers);
    if (match === "ambiguous") {
      const want = nameTokens(stop.label);
      const options = customers
        .filter((c) => [...nameTokens(c.name)].some((t) => want.has(t)))
        .map((c) => c.name);
      return { kind: "ambiguous", label: stop.label, options };
    }
    if (match?.address && match.lat != null && match.lng != null) {
      return { address: match.address, point: { lat: match.lat, lng: match.lng }, phone: match.phone };
    }
    return { kind: "no_address", label: stop.label };
  }
  const resolved = await resolveAddress(withArea(stop.address, areaHint(draft)));
  if (!resolved) return { kind: "not_found", label: stop.label, address: stop.address };
  if (
    draft.homeBaseLat != null &&
    draft.homeBaseLng != null &&
    distanceKm({ lat: draft.homeBaseLat, lng: draft.homeBaseLng }, resolved.location) > MAX_STOP_DISTANCE_KM
  ) {
    return { kind: "too_far", label: stop.label, found: resolved.formattedAddress };
  }
  const result = { address: resolved.formattedAddress, point: resolved.location, phone: null };
  await rememberStop(draft.id, stop.label, result);
  return result;
}

export async function routePlansToday(draftId: string, now = new Date()): Promise<number> {
  return prisma.prospectRoutePlan.count({
    where: { draftId, createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
  });
}

/** Save a home base (corrected by Google) on the draft. */
export async function setHomeBase(
  draft: ProviderSignupDraft,
  address: string,
): Promise<ProviderSignupDraft> {
  const resolved = await resolveAddress(withArea(address, draft.serviceArea));
  if (!resolved) {
    throw new RoutePlanNeedsInfo(
      `"${address}" wasn't found. Ask for their home base with the town (street and town is enough).`,
    );
  }
  return prisma.providerSignupDraft.update({
    where: { id: draft.id },
    data: {
      homeBaseAddress: resolved.formattedAddress,
      homeBaseLat: resolved.location.lat,
      homeBaseLng: resolved.location.lng,
    },
  });
}

export async function planRoute(input: {
  draft: ProviderSignupDraft;
  stops: RouteStopInput[];
  /** Set or replace the home base in the same call. */
  homeBase?: string;
  startTime?: string;
  returnHome?: boolean;
}): Promise<{ plan: RoutePlan; token: string }> {
  let { draft } = input;
  if (input.stops.length === 0) throw new RoutePlanError("Send me at least one stop.");
  if (input.stops.length > MAX_ROUTE_STOPS) {
    throw new RoutePlanError(`I can plan up to ${MAX_ROUTE_STOPS} stops at a time.`);
  }
  if ((await routePlansToday(draft.id)) >= MAX_ROUTE_PLANS_PER_DAY) {
    throw new RoutePlanError("That's the most routes I can plan today. Try again tomorrow.");
  }
  if (input.homeBase?.trim()) draft = await setHomeBase(draft, input.homeBase);

  const customers = await prisma.prospectCustomer.findMany({
    where: { draftId: draft.id, lat: { not: null } },
    select: { name: true, address: true, lat: true, lng: true, phone: true },
  });
  const outcomes: Array<ResolvedStop | StopProblem> = [];
  for (const stop of input.stops) outcomes.push(await resolveStop(draft, stop, customers));

  const problems = outcomes.filter((o): o is StopProblem => "kind" in o);
  const needsHome = draft.homeBaseLat == null || draft.homeBaseLng == null || !draft.homeBaseAddress;
  if (problems.length > 0 || needsHome) {
    throw new RoutePlanNeedsInfo(describeStopProblems(problems, needsHome));
  }

  const home = { lat: draft.homeBaseLat!, lng: draft.homeBaseLng! };
  const homeAddress = draft.homeBaseAddress!;
  const resolved = outcomes as ResolvedStop[];

  const matrix = await computeDriveMatrix([home, ...resolved.map((r) => r.point)]);
  if (!matrix) throw new RoutePlanError("I couldn't get drive times right now.");

  const optimizerStops: OptimizerStop[] = input.stops.map((s) => ({
    serviceMinutes: s.serviceMinutes ?? DEFAULT_SERVICE_MINUTES,
    arriveAfterMinutes: parseClock(s.arriveAfter),
    arriveBeforeMinutes: parseClock(s.arriveBefore),
  }));
  const startMinutes = parseClock(input.startTime) ?? 8 * 60;
  const returnHome = input.returnHome ?? true;

  const best = bestOrder(optimizerStops, matrix, startMinutes, returnHome);
  const given = simulateOrder(
    optimizerStops.map((_, i) => i),
    optimizerStops,
    matrix,
    startMinutes,
    returnHome,
  );

  const stops: PlannedStop[] = best.order.map((idx, i) => {
    const s = optimizerStops[idx]!;
    const eta = best.etaMinutes[i]!;
    return {
      label: input.stops[idx]!.label,
      address: resolved[idx]!.address,
      point: resolved[idx]!.point,
      phone: resolved[idx]!.phone,
      etaMinutes: eta,
      serviceMinutes: s.serviceMinutes,
      arriveAfterMinutes: s.arriveAfterMinutes,
      arriveBeforeMinutes: s.arriveBeforeMinutes,
      late: s.arriveBeforeMinutes != null && eta > s.arriveBeforeMinutes,
    };
  });

  const ordered = [home, ...stops.map((s) => s.point), ...(returnHome ? [home] : [])];
  const polyline = await computeRoutePolyline(ordered);

  const plan: RoutePlan = {
    homeBase: { address: homeAddress, point: home },
    startMinutes,
    stops,
    driveSeconds: best.driveSeconds,
    driveMeters: best.driveMeters,
    givenOrderDriveSeconds: given.driveSeconds,
    givenOrderDriveMeters: given.driveMeters,
    returnHome,
    polyline,
    mapsUrl: buildGoogleMapsDirectionsUrl(stops),
  };

  const token = randomBytes(16).toString("base64url");
  await prisma.prospectRoutePlan.create({
    data: { draftId: draft.id, token, plan: plan as unknown as object },
  });
  return { plan, token };
}

/** Plain-text summary for the agent to turn into its reply. */
export function describeRoutePlan(plan: RoutePlan): string {
  const lines = plan.stops.map((s, i) => {
    const window = s.arriveBeforeMinutes != null ? ` (needs before ${formatClock(s.arriveBeforeMinutes)})` : "";
    const late = s.late ? " LATE: can't make the window" : "";
    const phone = s.phone ? ` [phone ${s.phone}]` : "";
    return `${i + 1}. ${s.label}, arrive ${formatClock(s.etaMinutes)}${window}${late}${phone}`;
  });
  const saved = plan.givenOrderDriveSeconds - plan.driveSeconds;
  const savings =
    saved >= 120
      ? `Saves ${formatDuration(saved)} and ${metersToMiles(plan.givenOrderDriveMeters - plan.driveMeters)} mi versus the order they gave.`
      : "Their order was already about as fast as it gets; say so.";
  return [
    `Start ${formatClock(plan.startMinutes)} from home base.`,
    ...lines,
    `Driving: ${formatDuration(plan.driveSeconds)}, ${metersToMiles(plan.driveMeters)} mi${plan.returnHome ? " including the drive home" : ""}.`,
    savings,
    `One-tap Google Maps link (opens the whole day): ${plan.mapsUrl}`,
    "Drive times are typical, without live traffic. Arrival times assume each job takes the minutes listed.",
  ].join("\n");
}
