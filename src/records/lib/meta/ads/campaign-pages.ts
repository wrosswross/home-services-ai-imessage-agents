import { graphRequest, MetaGraphError } from "@/records/lib/meta/connect/graph";
import { adAccountNode, isThrottle } from "@/records/lib/meta/ads/insights";

/**
 * Which Pages a campaign promotes, so spend from an ad account shared by
 * several businesses (an agency's) counts only for this Page's campaigns.
 * One multi-id read per 50 campaigns: GET /?ids=...&fields=account_id,
 * adsets{promoted_object}, ads{creative{...}}.
 *
 * Docs read Nov 29, 2026 (Graph v27.0):
 * - Ad creative: actor_id "The actor ID (Page ID or User ID) of this
 *   creative"; object_story_spec holds "The Page ID and the content" of the
 *   post (page_id); effective_object_story_id is "The ID of a page post to use
 *   in an ad", formatted postOwnerID_postID.
 *   https://developers.facebook.com/docs/marketing-api/reference/ad-creative/
 * - Ad set promoted_object.page_id: "The ID of a Facebook Page"; "If you use
 *   page_id, the creative must promote that page_id". It is on the ad set.
 *   https://developers.facebook.com/docs/marketing-api/reference/ad-promoted-object/
 * Every call takes an injected `fetch` so tests stay offline.
 */

export type CampaignPages = {
  campaignId: string;
  /** "act_123"; null when Meta didn't say. */
  adAccountId: string | null;
  /** Every Page id the ad sets and ads name. Empty: Meta named none. */
  pageIds: string[];
};

const BATCH = 50;
const FIELDS =
  "account_id,adsets.limit(50){promoted_object}," +
  "ads.limit(50){creative{actor_id,object_story_spec{page_id},effective_object_story_id}}";

const str = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

const listOf = (edge: unknown): Array<Record<string, unknown>> => {
  const data = (edge as { data?: unknown } | null | undefined)?.data;
  return Array.isArray(data) ? data.map((row) => (row ?? {}) as Record<string, unknown>) : [];
};

/** The Page ids one campaign node names (ad sets' promoted_object, ads' creatives). */
export function pageIdsOfCampaign(node: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    const id = str(value);
    if (id && /^\d+$/.test(id)) ids.add(id);
  };
  for (const adset of listOf(node.adsets)) {
    add((adset.promoted_object as Record<string, unknown> | undefined)?.page_id);
  }
  for (const ad of listOf(node.ads)) {
    const creative = (ad.creative ?? {}) as Record<string, unknown>;
    add(creative.actor_id);
    add((creative.object_story_spec as Record<string, unknown> | undefined)?.page_id);
    const story = str(creative.effective_object_story_id);
    const owner = story?.match(/^(\d+)_\d+$/)?.[1];
    if (owner) add(owner);
  }
  return [...ids].sort();
}

const parse = (campaignId: string, raw: unknown): CampaignPages => {
  const node = (raw ?? {}) as Record<string, unknown>;
  const account = str(node.account_id);
  return {
    campaignId,
    adAccountId: account ? adAccountNode(account) : null,
    pageIds: pageIdsOfCampaign(node),
  };
};

const readBatch = async (
  ids: string[],
  userToken: string,
  fetchImpl: typeof fetch,
): Promise<CampaignPages[]> => {
  const data = await graphRequest(
    "GET",
    "",
    { ids: ids.join(","), fields: FIELDS, access_token: userToken },
    fetchImpl,
  );
  return ids.filter((id) => data[id]).map((id) => parse(id, data[id]));
};

/**
 * Pages for each campaign Meta lets this token read. Best effort: throttling
 * or Meta not answering stops early with what was read (the rest is asked
 * again tomorrow). A batch Meta refuses (one campaign it won't show fails the
 * whole multi-id read) is asked one campaign at a time, and an unreadable
 * campaign is left out.
 */
export async function fetchCampaignPages(
  campaignIds: string[],
  userToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CampaignPages[]> {
  const ids = [...new Set(campaignIds.filter((id) => /^\d+$/.test(id)))];
  const out: CampaignPages[] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    try {
      out.push(...(await readBatch(batch, userToken, fetchImpl)));
      continue;
    } catch (err) {
      if (isThrottle(err) || !(err instanceof MetaGraphError) || err.retryable) return out;
      if (batch.length === 1) continue;
    }
    for (const id of batch) {
      try {
        out.push(...(await readBatch([id], userToken, fetchImpl)));
      } catch (err) {
        if (isThrottle(err) || !(err instanceof MetaGraphError) || err.retryable) return out;
      }
    }
  }
  return out;
}
