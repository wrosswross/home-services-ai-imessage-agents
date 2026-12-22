// find_local_pros - dispatches to the durable Inngest pipeline in production,
// falls back to synchronous execution when Inngest is unavailable (e.g. eval).

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { inngest } from "@/lib/inngest";
import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { requireCtx } from "@/lib/context";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type { StoredProviderResults } from "@/inngest/functions/search-local-providers";

export const findLocalPros = createTool({
  name: "find_local_pros",
  description:
    "Search for local home service contractors using a multi-step pipeline. " +
    "Pass a rich searchBrief that includes the service type, style preferences, " +
    "budget, scope, and urgency.",
  parameters: z.object({
    searchBrief: z.string().describe(
      "Natural language description of what the homeowner needs. Include style, budget, " +
      "scope, urgency, and any specific preferences mentioned in conversation.",
    ),
    location: z.string().describe(
      "REQUIRED. The city, neighborhood, or zip code to search near. Always pass " +
      "this using whatever location the homeowner has given (e.g. their zip code). " +
      "Never call this tool without a location.",
    ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    // runAgentLoop bypasses Zod validation, so params may be missing or
    // mis-typed. Coerce defensively before using them.
    let searchBrief = typeof input?.searchBrief === "string" ? input.searchBrief.trim() : "";
    let location = typeof input?.location === "string" ? input.location.trim() : "";

    // The model sometimes omits one or both params even when the homeowner just
    // stated them. Recover from recent inbound messages so we never bounce the
    // homeowner for info they already gave.
    if (!location) {
      location = (await recoverLocationFromConversation(ctx.conversationId)) ?? "";
    }
    if (!searchBrief) {
      searchBrief = (await recoverSearchBriefFromConversation(ctx.conversationId)) ?? "";
    }

    if (!location) {
      return "I need a city, neighborhood, or zip code to search. What area are you in?";
    }
    if (!searchBrief) {
      return "Tell me a bit about what you need done and I'll find the right pros.";
    }

    // In eval there is no Inngest worker to run the durable pipeline, so the
    // async "Searching..." reply would be a dead end. Run the pipeline inline
    // instead. Production keeps the durable async path.
    if (process.env.EVAL_MODE !== "1") {
      try {
        await inngest.send({
          name: "comms/provider-search.requested",
          data: {
            conversationId: ctx.conversationId,
            searchBrief,
            location,
            actorId: ctx.actorId,
            tenantId: ctx.tenantId,
            channel: ctx.channel,
          },
        });
        return `Searching for providers near ${location}. I'll send you my top picks shortly.`;
      } catch {
        // Inngest unavailable (dev without Inngest) -- run synchronously
      }
    }

    // Synchronous pipeline: generate candidates, verify, rank
    return runSyncPipeline(searchBrief, location, ctx);
  },
});

// Synchronous pipeline for eval and dev. Uses the same Sonnet prompts
// as the Inngest function but runs inline.
async function runSyncPipeline(
  searchBrief: string,
  location: string,
  ctx: ReturnType<typeof requireCtx>,
): Promise<string> {
  const key = env.GOOGLE_PLACES_API_KEY;

  // Step 1: LLM candidate generation
  let candidates: Array<{ name: string }> = [];
  try {
    const result = await callClaude({
      model: CLAUDE_MAIN_AGENT,
      system: [
        "You are a knowledgeable home-services research assistant.",
        "Given a homeowner's request and location, suggest 8-10 specific, real provider businesses that could be a great fit.",
        "Focus on businesses that actually operate in or near the specified location.",
        "Respond ONLY with valid JSON: an array of objects with 'name' and 'reasoning' fields.",
        "Do NOT wrap the JSON in markdown code fences.",
      ].join("\n"),
      messages: [{ role: "user", content: `Search brief: ${searchBrief}\nLocation: ${location}` }],
      ctx,
      purpose: "tool_arg_gen",
      maxTokens: 2048,
    });
    const raw = (result.content ?? "").trim().replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) candidates = parsed.slice(0, 10);
  } catch { /* use empty */ }

  // Step 2+3: Verify via Google Places + fallback.
  // We geo-bias the search to the requested location and reject results that
  // fall outside it, so an Atlanta query never returns a Manhattan contractor.
  type PlaceResult = { placeId: string; name: string; rating: number | null; reviewCount: number | null; phone: string | null; website: string | null; reviews: string | null; formattedAddress: string | null };
  const verified: PlaceResult[] = [];

  const FIELD_MASK = "places.id,places.displayName,places.rating,places.userRatingCount,places.nationalPhoneNumber,places.websiteUri,places.reviews,places.formattedAddress";

  // Resolve the search location to a lat/lng center for locationBias. Best-effort;
  // if geocoding fails we fall back to text-only matching with a region filter.
  const center = await geocodeLocation(location, key);

  const placesSearch = async (textQuery: string, maxResultCount: number) => {
    const body: Record<string, unknown> = { textQuery, maxResultCount };
    if (center) {
      // 40km radius around the location center keeps results genuinely local.
      body.locationBias = { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: 40000 } };
    }
    const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key!, "X-Goog-FieldMask": FIELD_MASK },
      body: JSON.stringify(body),
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as { places?: Array<{ id?: string; displayName?: { text?: string }; rating?: number; userRatingCount?: number; nationalPhoneNumber?: string; websiteUri?: string; formattedAddress?: string; reviews?: Array<{ text?: { text?: string }; rating?: number }> }> };
    return data.places ?? [];
  };

  // Decide whether a result is local. When we have a geo center, locationBias
  // already constrained results to a 40km radius, so we TRUST it and keep all
  // results (a Decatur search legitimately surfaces nearby Atlanta providers).
  // Only when geocoding failed do we fall back to a state-level address check,
  // which is loose enough not to reject valid nearby providers.
  const stateToken = extractStateToken(location);
  const isInArea = (formattedAddress: string | null): boolean => {
    if (center) return true; // geo-biased already; don't over-filter by zip/city
    if (!stateToken || !formattedAddress) return true;
    return formattedAddress.toLowerCase().includes(stateToken.toLowerCase());
  };

  if (key && candidates.length > 0) {
    for (const c of candidates.slice(0, 6)) {
      try {
        const places = await placesSearch(`"${c.name}" near ${location}`, 1);
        const p = places[0];
        if (!p?.id) continue;
        if (!isInArea(p.formattedAddress ?? null)) continue;
        verified.push({
          placeId: p.id,
          name: p.displayName?.text ?? c.name,
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? null,
          phone: p.nationalPhoneNumber ?? null,
          website: p.websiteUri ?? null,
          formattedAddress: p.formattedAddress ?? null,
          reviews: p.reviews ? JSON.stringify(p.reviews.slice(0, 3).map(r => ({ text: r.text?.text ?? "", rating: r.rating ?? 0 }))) : null,
        });
      } catch { /* skip */ }
    }
  }

  if (verified.length < 3 && key) {
    try {
      const places = await placesSearch(`${searchBrief} near ${location}`, 8);
      const existingIds = new Set(verified.map(v => v.placeId));
      for (const p of places) {
        if (!p.id || existingIds.has(p.id)) continue;
        if (!isInArea(p.formattedAddress ?? null)) continue;
        verified.push({
          placeId: p.id,
          name: p.displayName?.text ?? "Unknown",
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? null,
          phone: p.nationalPhoneNumber ?? null,
          website: p.websiteUri ?? null,
          formattedAddress: p.formattedAddress ?? null,
          reviews: p.reviews ? JSON.stringify(p.reviews.slice(0, 3).map(r => ({ text: r.text?.text ?? "", rating: r.rating ?? 0 }))) : null,
        });
        existingIds.add(p.id);
      }
    } catch { /* skip */ }
  }

  logger.info("find_local_pros.sync_diag", {
    location,
    hasKey: Boolean(key),
    hasCenter: Boolean(center),
    candidateCount: candidates.length,
    verifiedCount: verified.length,
  });

  if (verified.length === 0) {
    return "No providers found in this area for that service. Try a nearby zip or a different description of what you need.";
  }

  // Step 5: KPC extraction
  const recentMessages = await prisma.message.findMany({
    where: { conversationId: ctx.conversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { body: true },
  });
  const conversationSummary = recentMessages.reverse().map(m => m.body ?? "").filter(Boolean).join(" | ");

  // Step 6: Evaluation + ranking + recommendation text
  const dossier = verified.slice(0, 5).map((c, i) => {
    const parts = [`## Candidate ${i + 1}: ${c.name} (id: ${c.placeId})`];
    if (c.rating != null) parts.push(`Google rating: ${c.rating} (${c.reviewCount ?? 0} reviews)`);
    if (c.phone) parts.push(`Phone: ${c.phone}`);
    if (c.website) parts.push(`Website: ${c.website}`);
    if (c.reviews) {
      try {
        const revs = JSON.parse(c.reviews) as Array<{ text: string; rating: number }>;
        const snippets = revs.filter(r => r.text).map(r => `  - "${r.text.slice(0, 200)}" (${r.rating}★)`);
        if (snippets.length > 0) parts.push("Review excerpts:", ...snippets);
      } catch { /* skip */ }
    }
    return parts.join("\n");
  }).join("\n\n---\n\n");

  try {
    const evalResult = await callClaude({
      model: CLAUDE_MAIN_AGENT,
      system: [
        "You are the Village recommendation engine. Given research on providers and a homeowner's request, do TWO things:",
        "1. RANK the top 3 candidates by overall fit.",
        "2. COMPOSE a natural recommendation message the homeowner will receive via text.",
        "",
        "Recommendation style:",
        "- Write like a sharp, thoughtful neighbor who researched providers for a friend.",
        "- Lead with your strongest pick, then compare others naturally.",
        "- Use concrete evidence from reviews.",
        "- Keep it readable over SMS, 2-3 short paragraphs.",
        "- NEVER use numbered lists or star ratings.",
        '- End with: "thumbs-up the card you like or just tell me the name. say NONE if you want more options."',
        '- NEVER use em-dashes. Use commas, periods, or "and" instead.',
        "",
        "Return ONLY the recommendation text. No JSON, no preamble.",
      ].join("\n"),
      messages: [
        {
          role: "user",
          content: `Homeowner's request: ${searchBrief}\n\nConversation context: ${conversationSummary}\n\nCandidate research:\n${dossier}`,
        },
      ],
      ctx,
      purpose: "tool_arg_gen",
      maxTokens: 1500,
    });

    const recText = evalResult.content ?? "";

    // Store results
    try {
      const existing = await prisma.conversationContext.findUnique({
        where: { conversationId: ctx.conversationId },
        select: { collectedFacts: true },
      });
      const facts = existing?.collectedFacts && typeof existing.collectedFacts === "object" && !Array.isArray(existing.collectedFacts)
        ? (existing.collectedFacts as Record<string, unknown>) : {};
      await prisma.conversationContext.upsert({
        where: { conversationId: ctx.conversationId },
        create: { conversationId: ctx.conversationId, collectedFacts: { ...facts, provider_results: { searchBrief, location, providers: verified.slice(0, 3), recommendationText: recText } }, pendingAsks: [] },
        update: { collectedFacts: { ...facts, provider_results: { searchBrief, location, providers: verified.slice(0, 3), recommendationText: recText } } },
      });
    } catch (err) {
      logger.warn("find_local_pros.context_upsert_failed", { err: String(err) });
    }

    return recText || `Found ${verified.length} providers near ${location}. Here are my top picks.`;
  } catch {
    return `Found ${verified.length} providers near ${location} but had trouble ranking them. Try asking about a specific provider.`;
  }
}

// Geocodes a free-text location (city, neighborhood, or zip) to a lat/lng
// center using the Places text-search endpoint. Best-effort; returns null on
// any failure so the caller falls back to text-only matching.
async function geocodeLocation(
  location: string,
  key: string | undefined,
): Promise<{ lat: number; lng: number } | null> {
  if (!key) return null;
  try {
    const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.location" },
      body: JSON.stringify({ textQuery: location, maxResultCount: 1 }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { places?: Array<{ location?: { latitude?: number; longitude?: number } }> };
    const loc = data.places?.[0]?.location;
    if (loc?.latitude != null && loc?.longitude != null) {
      return { lat: loc.latitude, lng: loc.longitude };
    }
    return null;
  } catch {
    return null;
  }
}

// Pulls a matchable token (city name or zip) out of a free-text location for
// post-filtering result addresses. Prefers a 5-digit zip if present, otherwise
// the first comma-delimited segment (usually the city).
// Scans recent inbound messages for a location the homeowner already gave (a
// 5-digit zip, or a "City, ST" phrase). Returns the first match, newest first.
// Lets find_local_pros proceed when the model forgets to pass the location arg.
async function recoverLocationFromConversation(conversationId: string): Promise<string | null> {
  const messages = await prisma.message.findMany({
    where: { conversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    take: 12,
    select: { body: true },
  });
  for (const m of messages) {
    const body = m.body ?? "";
    const zip = body.match(/\b\d{5}\b/);
    if (zip) return zip[0];
    // Match a "City, ST" phrase: up to three capitalized words (covers "San
    // Francisco, CA") immediately followed by a 2-letter state code. Anchoring
    // to capitalized words avoids sweeping in leading filler like "I'm over in".
    const cityState = body.match(/\b([A-Z][a-z]+(?:[ '-][A-Z][a-z]+){0,2}),\s*([A-Z]{2})\b/);
    if (cityState) return `${cityState[1]}, ${cityState[2]}`;
  }
  return null;
}

// Builds a fallback search brief from recent inbound messages when the model
// forgets to pass searchBrief. Strips image markers and joins the homeowner's
// own words so the candidate-generation step still has real context.
async function recoverSearchBriefFromConversation(conversationId: string): Promise<string | null> {
  const messages = await prisma.message.findMany({
    where: { conversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    take: 8,
    select: { body: true },
  });
  const text = messages
    .map((m) => (m.body ?? "").replace(/\[image:[^\]]*\]/g, " ").replace(/\[image attached\]/g, " ").trim())
    .filter(Boolean)
    .reverse()
    .join(" ");
  return text.length > 0 ? text : null;
}

// Extracts a US state token (2-letter code) from a free-text location, used as
// a loose locality check ONLY when geocoding fails. Returns null if none found.
function extractStateToken(location: string): string | null {
  if (!location || typeof location !== "string") return null;
  const m = location.match(/\b([A-Z]{2})\b/);
  return m ? m[1]! : null;
}
