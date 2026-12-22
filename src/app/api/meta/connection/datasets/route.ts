import { NextResponse } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { requireMetaOwner } from "@/records/lib/meta/connect/auth";
import { getMetaOwnerView } from "@/records/lib/meta/connect/owner-state";
import { lookUpDataset } from "@/records/lib/meta/results/datasets";
import { isMetaResultsOnForProvider } from "@/records/lib/meta/results/flag";
import { queueMetaResults } from "@/records/lib/meta/results/queue";

/**
 * GET: looks up the datasets the connector's ad accounts share, right now
 *. Village picks the one dataset itself when it is a CRM dataset;
 * otherwise the drawer lists them for the owner to pick once. 404 while
 * META_CAPI_ENABLED is off. Returns the list (id and name only) and the
 * drawer's updated state.
 */
export async function GET() {
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  if (!isMetaResultsOnForProvider(owner.providerProfileId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const connection = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, status: true, datasetId: true },
  });
  if (!connection || connection.status === "disconnected") {
    return NextResponse.json({ error: "Not connected" }, { status: 404 });
  }
  let result;
  try {
    result = await lookUpDataset(connection.id);
  } catch {
    return NextResponse.json({ error: "Try again" }, { status: 502 });
  }
  // Village just found the dataset: what is due goes now, not tomorrow.
  if (!connection.datasetId && result.datasetId) {
    await queueMetaResults(owner.providerProfileId, "owner");
  }
  return NextResponse.json({
    datasets: result.datasets.map((d) => ({ id: d.id, name: d.name })),
    datasetId: result.datasetId,
    view: await getMetaOwnerView(owner.providerProfileId),
  });
}
