import "server-only";

import type { MetaDatasetLookup } from "@/records/db/client";

import { fetchAdAccounts, graphRequest, MetaGraphError } from "@/records/lib/meta/connect/graph";
import { adAccountNode, isThrottle, isTokenInvalid } from "@/records/lib/meta/ads/insights";
import { MAX_AD_ACCOUNTS } from "@/records/lib/meta/ads/fetch-spend";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { prisma } from "@/records/lib/prisma";

/**
 * Finding the dataset results go to. Nothing to paste: Village
 * lists the datasets in the ad accounts the connector shared and picks one
 * itself when that is safe; otherwise the owner picks once from a list.
 *
 * Meta documents no way for a tech provider to find a client's dataset
 * without Meta Business Extension (a private, allow-listed permission). What
 * works with the stored ads user token (ads_read / ads_management):
 * - GET /act_{ad_account_id}/adspixels: "A list of AdsPixel nodes".
 *   https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adspixels
 * - AdsPixel fields id, name, is_unavailable, and is_crm: "true if the pixel
 *   has a lead gen data source config" (a CRM dataset).
 *   https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ads-pixel
 * Not used: POST /{page_id}/dataset (Conversions API for Business Messaging)
 * creates a dataset when the Page has none and needs page_events, which is
 * not in Village's permission set. GET /{business_id}/owned_pixels and
 * /client_pixels need a business system-user token Village doesn't hold.
 * (All read Nov 29, 2026.)
 */

export type MetaDataset = { id: string; name: string | null; isCrm: boolean };

export type DatasetChoice =
  | { lookup: "found"; dataset: MetaDataset }
  | { lookup: "pick"; datasets: MetaDataset[] }
  | { lookup: "none" };

/** A lookup older than this is done again by the next send (about daily). */
export const DATASET_LOOKUP_TTL_MS = 20 * 60 * 60 * 1000;

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim()
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : null;

/**
 * Village picks only when exactly one dataset is reachable and it is a CRM
 * dataset (linked to lead forms). Anything else is the owner's pick, CRM
 * datasets listed first.
 */
export function chooseDataset(datasets: MetaDataset[]): DatasetChoice {
  if (datasets.length === 0) return { lookup: "none" };
  if (datasets.length === 1 && datasets[0]!.isCrm) {
    return { lookup: "found", dataset: datasets[0]! };
  }
  const sorted = [...datasets].sort(
    (a, b) =>
      Number(b.isCrm) - Number(a.isCrm) ||
      (a.name ?? "").localeCompare(b.name ?? "") ||
      a.id.localeCompare(b.id),
  );
  return { lookup: "pick", datasets: sorted };
}

/** Datasets in the shared ad accounts, without unavailable ones and without repeats. */
export async function listReachableDatasets(
  userToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MetaDataset[]> {
  const accounts = (await fetchAdAccounts(userToken, fetchImpl)).slice(0, MAX_AD_ACCOUNTS);
  const byId = new Map<string, MetaDataset>();
  for (const account of accounts) {
    let data: Record<string, unknown>;
    try {
      data = await graphRequest(
        "GET",
        `${adAccountNode(account.id)}/adspixels`,
        { fields: "id,name,is_crm,is_unavailable", limit: "50", access_token: userToken },
        fetchImpl,
      );
    } catch (err) {
      // One account the person can't read datasets on (no ads_read there): leave it out.
      if (
        err instanceof MetaGraphError &&
        !err.retryable &&
        !isTokenInvalid(err) &&
        !isThrottle(err)
      )
        continue;
      throw err;
    }
    const rows = Array.isArray(data.data) ? data.data : [];
    for (const raw of rows) {
      const row = raw as Record<string, unknown>;
      const id = str(row.id);
      if (!id || row.is_unavailable === true || byId.has(id)) continue;
      byId.set(id, { id, name: str(row.name), isCrm: row.is_crm === true });
    }
  }
  return [...byId.values()];
}

export type DatasetLookupResult = {
  lookup: MetaDatasetLookup;
  datasetId: string | null;
  datasets: MetaDataset[];
};

export type DatasetDeps = {
  fetchImpl?: typeof fetch;
  decrypt?: (stored: string) => string;
  list?: (userToken: string) => Promise<MetaDataset[]>;
};

/**
 * Looks the datasets up now and stores the outcome on the connection. A
 * dataset already found or picked stays unless it is gone from the list.
 * Throttling and network trouble throw (the caller retries); a dead token
 * reads as no ad account.
 */
export async function lookUpDataset(
  connectionId: string,
  deps: DatasetDeps = {},
  now: Date = new Date(),
): Promise<DatasetLookupResult> {
  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: connectionId },
    select: { id: true, adsTokenCiphertext: true, datasetId: true, datasetLookup: true },
  });
  if (!connection) return { lookup: "no_ad_account", datasetId: null, datasets: [] };

  const save = async (result: DatasetLookupResult, name: string | null) => {
    await prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: {
        datasetId: result.datasetId,
        datasetName: name,
        datasetLookup: result.lookup,
        datasetCheckedAt: now,
      },
      select: { id: true },
    });
    return result;
  };

  if (!connection.adsTokenCiphertext) {
    return save({ lookup: "no_ad_account", datasetId: null, datasets: [] }, null);
  }
  let datasets: MetaDataset[];
  try {
    const token = (deps.decrypt ?? decryptMetaToken)(connection.adsTokenCiphertext);
    datasets = await (
      deps.list ?? ((t: string) => listReachableDatasets(t, deps.fetchImpl ?? globalThis.fetch))
    )(token);
  } catch (err) {
    if (err instanceof MetaGraphError && (err.retryable || isThrottle(err))) throw err;
    return save({ lookup: "no_ad_account", datasetId: null, datasets: [] }, null);
  }

  // The owner's pick (or Village's) holds while that dataset is still reachable.
  const kept = connection.datasetId
    ? datasets.find((d) => d.id === connection.datasetId)
    : undefined;
  if (kept && (connection.datasetLookup === "picked" || connection.datasetLookup === "found")) {
    return save({ lookup: connection.datasetLookup, datasetId: kept.id, datasets }, kept.name);
  }
  const choice = chooseDataset(datasets);
  if (choice.lookup === "found") {
    return save({ lookup: "found", datasetId: choice.dataset.id, datasets }, choice.dataset.name);
  }
  if (choice.lookup === "pick") {
    return save({ lookup: "pick", datasetId: null, datasets: choice.datasets }, null);
  }
  return save({ lookup: "none", datasetId: null, datasets: [] }, null);
}

/** The owner's pick. Only a dataset Village can reach right now is accepted. */
export async function pickDataset(
  connectionId: string,
  datasetId: string,
  deps: DatasetDeps = {},
  now: Date = new Date(),
): Promise<boolean> {
  const result = await lookUpDataset(connectionId, deps, now);
  const picked = result.datasets.find((d) => d.id === datasetId);
  if (!picked) return false;
  await prisma.metaPageConnection.update({
    where: { id: connectionId },
    data: {
      datasetId: picked.id,
      datasetName: picked.name,
      datasetLookup: "picked",
      datasetCheckedAt: now,
    },
    select: { id: true },
  });
  return true;
}
