import { NextResponse, type NextRequest } from "next/server";

import { parseLeadgenWebhook, verifyMetaSignature, verifySubscription } from "@/records/lib/meta/lead-ads";
import { processMetaLead, readMetaLeadAdsConfig } from "@/records/lib/meta/process-lead-ad";
import { findPageConnection, markPageConnectionError } from "@/records/lib/meta/find-page-connection";
import { recordMetaLeadReceipt } from "@/records/lib/meta/lead-receipts";
import { readVillagePageId, resolveLeadgenRoute } from "@/records/lib/meta/route-leadgen";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { noteConnectionWebhook } from "@/records/lib/meta/health/webhook-signal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta lead ads webhook (Page subscription, field `leadgen`).
 *
 * GET: subscription handshake: echo hub.challenge when hub.verify_token
 *        matches META_LEADGEN_VERIFY_TOKEN.
 * POST: a new lead. Verified with X-Hub-Signature-256 (META_APP_SECRET) and
 *        routed by page_id: an active Page connection first, else Village's
 *        own Page (META_VILLAGE_PAGE_ID, delivered to the Inbox of
 *        META_LEADS_PROVIDER_PROFILE_ID). The lead is fetched from the Graph
 *        API, texts the owner, and gives the customer Vinny's first reply.
 *        Village's own Page's leads
 *        are owners asking about Village instead: a /admin/pipeline row and
 *        comms' prospect agent (src/lib/meta/village-prospect-lead.ts).
 *        Any other Page is logged and ignored.
 *
 * Returns 500 only when a lead could not be fetched for a reason that may
 * clear (Graph down, rate limit), so Meta retries; leadgen_id idempotency
 * keeps those retries from texting twice.
 */
export async function GET(request: NextRequest) {
  const challenge = verifySubscription(
    request.nextUrl.searchParams,
    process.env.META_LEADGEN_VERIFY_TOKEN?.trim(),
  );
  if (challenge === null) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return new NextResponse(challenge, {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
}

export async function POST(request: NextRequest) {
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appSecret) {
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const rawBody = await request.text();
  if (!verifyMetaSignature(rawBody, request.headers.get("x-hub-signature-256"), appSecret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: unknown = null;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const changes = parseLeadgenWebhook(body);
  if (changes.length === 0) return NextResponse.json({ ok: true, leads: 0 });

  const villagePageId = readVillagePageId();
  const deps = { findConnection: findPageConnection, decryptToken: decryptMetaToken };
  const routed = [];
  for (const change of changes) {
    const route = await resolveLeadgenRoute(change, villagePageId, deps);
    if (route.kind === "ignored" && route.reason === "connection_not_active") {
      // A 200 stops Meta resending it; the daily check pulls it after a reconnect.
      console.warn("[meta-leadgen] lead for a Page whose connection is not active, ignored", {
        leadgenId: change.leadgenId,
        pageId: change.pageId,
        connectionId: route.connectionId,
      });
    } else if (route.kind === "ignored") {
      // A 200 stops Meta resending it. Error level: a wrong
      // META_VILLAGE_PAGE_ID would silently drop Village's own leads.
      console.error("[meta-leadgen] lead for a Page with no Village account, ignored", {
        leadgenId: change.leadgenId,
        pageId: change.pageId,
        configuredVillagePageId: villagePageId,
        reason: route.reason,
      });
    } else if (route.kind === "deferred") {
      // Meta's retries would fail the same way; the daily check delivers it
      // once the key is fixed.
      console.error("[meta-leadgen] lead for a connected Page left for the daily check", {
        leadgenId: change.leadgenId,
        pageId: change.pageId,
        connectionId: route.connectionId,
        reason: route.reason,
      });
      await markPageConnectionError(route.connectionId, route.reason);
    }
    routed.push({ change, route });
  }

  const forVillage = routed.filter((r) => r.route.kind === "village").map((r) => r.change);
  const envConfig = forVillage.length > 0 ? readMetaLeadAdsConfig() : null;
  if (forVillage.length > 0 && !envConfig) {
    console.error(
      "[meta-leadgen] lead received but META_PAGE_ACCESS_TOKEN or META_LEADS_PROVIDER_PROFILE_ID is not set",
      {
        leadgenIds: forVillage.map((c) => c.leadgenId),
      },
    );
    // 503 so Meta keeps retrying until the env is fixed.
    return NextResponse.json({ error: "Lead delivery not configured" }, { status: 503 });
  }

  const outcomes: string[] = [];
  for (const { change, route } of routed) {
    if (route.kind === "ignored" || route.kind === "deferred") {
      // Every lead gets a receipt, even one Village did not deliver.
      await recordMetaLeadReceipt({
        change,
        lead: null,
        connectionId: route.connectionId,
        isTest: false,
      });
      outcomes.push(route.kind);
      continue;
    }
    const config = route.kind === "connection" ? route.config : envConfig;
    // Unreachable: a village route without env config returned 503 above.
    if (!config) continue;
    const outcome = await processMetaLead(change, config);
    if (outcome.status === "retry_later" || outcome.status === "failed") {
      console.error("[meta-leadgen] lead not delivered", {
        leadgenId: change.leadgenId,
        ...outcome,
      });
    }
    if (route.kind === "connection" && config.connectionId) {
      await noteConnectionWebhook(config.connectionId, outcome);
    }
    outcomes.push(outcome.status);
  }

  if (outcomes.includes("retry_later")) {
    return NextResponse.json({ ok: false, outcomes }, { status: 500 });
  }
  return NextResponse.json({ ok: true, outcomes });
}
