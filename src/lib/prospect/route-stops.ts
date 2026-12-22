// Pure helpers for resolving route stops: town context for bare street
// addresses, the wrong-town distance guard, and one combined "what I still
// need" message so a new provider is never asked one name at a time.

import type { LatLng } from "@/lib/prospect/google";

/** "220 W Ponce de Leon Ave, Decatur, GA 30030, USA" -> "Decatur, GA". */
export function townOf(formattedAddress: string | null): string | null {
  if (!formattedAddress) return null;
  const parts = formattedAddress.split(",").map((p) => p.trim());
  if (parts.length < 3) return null;
  const state = parts[parts.length - 2]!.split(" ")[0];
  return `${parts[parts.length - 3]}, ${state}`;
}

/** Add the town only when they gave just a street ("88 Ponce Pl"). */
export function withArea(address: string, area: string | null): string {
  if (!area || address.includes(",") || /\b\d{5}\b/.test(address)) return address;
  return `${address}, ${area}`;
}

/** Further than this from home base is almost always a wrong-town match. */
export const MAX_STOP_DISTANCE_KM = 80;

export function distanceKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export type ResolvedStop = { address: string; point: LatLng; phone: string | null };

export type StopProblem =
  | { kind: "no_address"; label: string }
  | { kind: "ambiguous"; label: string; options: string[] }
  | { kind: "not_found"; label: string; address: string }
  | { kind: "too_far"; label: string; found: string };

/** One message the agent can turn into a single ask, never one name at a time. */
export function describeStopProblems(problems: StopProblem[], needsHome: boolean): string {
  const asks: string[] = [];
  if (needsHome) asks.push("where they start the day (home or shop address)");
  const noAddress = problems.filter((p) => p.kind === "no_address").map((p) => p.label);
  if (noAddress.length > 0) {
    asks.push(`the address for ${noAddress.join(", ")} (street and town is enough)`);
  }
  for (const p of problems) {
    if (p.kind === "ambiguous") asks.push(`which ${p.label} they mean: ${p.options.join(" or ")}`);
    if (p.kind === "not_found") asks.push(`a fuller address for ${p.label} ("${p.address}" wasn't found)`);
    if (p.kind === "too_far") {
      asks.push(`whether ${p.label} is right: the closest match was ${p.found}, far from their home base`);
    }
  }
  return `Can't plan yet. In ONE short message, ask for: ${asks.join("; ")}. Stops that already have addresses are saved, so they only need to answer these.`;
}
