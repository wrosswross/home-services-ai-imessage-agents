// GET /api/prospect/map/route/<token>      numbered route for a planned day
// GET /api/prospect/map/customers/<token>  a pin per imported customer
//
// Proxies Google Static Maps so the API key never leaves the server. The token
// is the access credential (same model as quote/invoice PDFs).

import { prisma } from "@/lib/prisma";
import { buildStaticMapUrl, type StaticMapMarker } from "@/lib/prospect/google";
import type { RoutePlan } from "@/lib/prospect/route-plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HOME_COLOR = "0x13A448";
const MAX_CUSTOMER_PINS = 100;

async function routeMarkers(token: string) {
  const row = await prisma.prospectRoutePlan.findUnique({
    where: { token },
    select: { plan: true },
  });
  if (!row) return null;
  const plan = row.plan as unknown as RoutePlan;
  const markers: StaticMapMarker[] = [
    { point: plan.homeBase.point, label: "H", color: HOME_COLOR },
    ...plan.stops.map((s, i) => ({ point: s.point, label: String(i + 1) })),
  ];
  return { markers, polyline: plan.polyline };
}

async function customerMarkers(token: string) {
  const draft = await prisma.providerSignupDraft.findUnique({
    where: { customersToken: token },
    select: { id: true, homeBaseLat: true, homeBaseLng: true },
  });
  if (!draft) return null;
  const customers = await prisma.prospectCustomer.findMany({
    where: { draftId: draft.id, lat: { not: null }, lng: { not: null } },
    select: { lat: true, lng: true },
    take: MAX_CUSTOMER_PINS,
  });
  const markers: StaticMapMarker[] = customers.map((c) => ({
    point: { lat: c.lat!, lng: c.lng! },
  }));
  if (draft.homeBaseLat != null && draft.homeBaseLng != null) {
    markers.push({
      point: { lat: draft.homeBaseLat, lng: draft.homeBaseLng },
      label: "H",
      color: HOME_COLOR,
    });
  }
  return { markers, polyline: null };
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ kind: string; token: string }> },
) {
  const { kind, token } = await params;
  const found =
    kind === "route"
      ? await routeMarkers(token)
      : kind === "customers"
        ? await customerMarkers(token)
        : null;
  if (!found || found.markers.length === 0) {
    return new Response("Not found", { status: 404 });
  }
  const url = buildStaticMapUrl({ markers: found.markers, polyline: found.polyline });
  if (!url) return new Response("Maps not configured", { status: 503 });

  const upstream = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!upstream?.ok) return new Response("Map unavailable", { status: 502 });
  return new Response(await upstream.arrayBuffer(), {
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "image/png",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
