import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import { requireMetaOwner } from "@/records/lib/meta/connect/auth";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { revokeOpenConnectLinks } from "@/records/lib/meta/connect/links";
import { getMetaOwnerView } from "@/records/lib/meta/connect/owner-state";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { META_GRAPH_BASE } from "@/records/lib/meta/graph-version";
import { mirrorLeadAdsEvent } from "@/records/lib/meta/health/lead-ads-events";
import { redactReceiptsForConnections } from "@/records/lib/meta/retention";
import { pickDataset } from "@/records/lib/meta/results/datasets";
import { isMetaResultsOnForProvider } from "@/records/lib/meta/results/flag";
import { queueMetaResults } from "@/records/lib/meta/results/queue";

/**
 * The owner's Meta lead ads drawer. 404 unless the provider is on
 * META_LEAD_ADS_PROVIDER_PROFILE_IDS, so the Get work row stays hidden.
 * GET: the drawer's state. PATCH: who Vinny texts first, and results to
 * Meta. DELETE: disconnect.
 */

export async function GET() {
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  return NextResponse.json(await getMetaOwnerView(owner.providerProfileId));
}

const patchSchema = z
  .object({
    textingMode: z.enum(["all", "checkbox"]).optional(),
    sendResults: z.boolean().optional(),
    datasetId: z
      .string()
      .regex(/^\d{1,32}$/)
      .optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined));

/**
 * textingMode: who Vinny texts first. sendResults and datasetId: "Send
 * results to Meta", only while META_CAPI_ENABLED is on. A dataset
 * id is accepted only when Village can reach it right now.
 */
export async function PATCH(request: NextRequest) {
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const { textingMode, sendResults, datasetId } = parsed.data;
  const resultsChange = sendResults !== undefined || datasetId !== undefined;
  if (resultsChange && !isMetaResultsOnForProvider(owner.providerProfileId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const connection = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, sendResults: true },
  });
  if (!connection) return NextResponse.json({ error: "Not connected" }, { status: 404 });

  if (datasetId !== undefined) {
    let picked = false;
    try {
      picked = await pickDataset(connection.id, datasetId);
    } catch {
      return NextResponse.json({ error: "Try again" }, { status: 502 });
    }
    if (!picked) return NextResponse.json({ error: "Dataset not found" }, { status: 400 });
  }
  const turningOn = sendResults === true && !connection.sendResults;
  if (textingMode !== undefined || sendResults !== undefined) {
    await prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: {
        ...(textingMode !== undefined ? { textingMode } : {}),
        ...(sendResults !== undefined ? { sendResults } : {}),
        // Switched back on: only what happens from now goes to Meta.
        ...(turningOn ? { resultsSince: new Date() } : {}),
      },
      select: { id: true },
    });
  }
  if (turningOn || datasetId !== undefined) {
    await queueMetaResults(owner.providerProfileId, "owner");
  }
  return NextResponse.json(await getMetaOwnerView(owner.providerProfileId));
}

export async function DELETE() {
  const owner = await requireMetaOwner();
  if (owner instanceof NextResponse) return owner;
  const connection = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId: owner.providerProfileId },
    select: { id: true, pageId: true, pageName: true, tokenCiphertext: true },
  });
  // A link sent before the disconnect must not connect the Page again later.
  await revokeOpenConnectLinks(owner.providerProfileId);
  if (!connection) return NextResponse.json(await getMetaOwnerView(owner.providerProfileId));

  // Best effort: take Village's app off the Page so Meta stops sending its leads.
  try {
    const token = decryptMetaToken(connection.tokenCiphertext);
    await fetch(`${META_GRAPH_BASE}/${encodeURIComponent(connection.pageId)}/subscribed_apps`, {
      method: "DELETE",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: token }).toString(),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // The row goes either way; routing ignores a Page with no connection.
  }

  // Deleting frees the Page for another business and drops the stored token.
  // Receipts and the audit trail keep their rows (connection_id set null);
  // the receipts lose the people's form answers first.
  await redactReceiptsForConnections([connection.id]);
  await prisma.metaPageConnection.delete({ where: { id: connection.id }, select: { id: true } });
  // An open "leads stopped" item has nothing left to fix.
  await mirrorLeadAdsEvent(owner.providerProfileId, {
    kind: "disconnected",
    idempotencyKey: `meta-disconnected:${connection.id}`,
    pageName: connection.pageName,
  });
  await recordMetaConnectionEvent({
    providerProfileId: owner.providerProfileId,
    kind: "disconnected",
    actorName: owner.firstName,
    detail: { pageId: connection.pageId, pageName: connection.pageName },
  });
  return NextResponse.json(await getMetaOwnerView(owner.providerProfileId));
}
