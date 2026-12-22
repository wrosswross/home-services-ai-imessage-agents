// search-local-providers: durable Inngest function that runs the 6-step
// provider search pipeline. Ported from the original Village app's
// search-function.ts with these adaptations:
//   - Uses callClaude + CLAUDE_MAIN_AGENT instead of createMessageWithRetry + VILLAGE_MODEL
//   - Stores results in ConversationContext.collectedFacts (no ScoutedProvider table)
//   - Sends via blooioSendCardCarousel (SMS) or persists text summary (email)
//   - All LLM calls use Sonnet (CLAUDE_MAIN_AGENT) per model-selection override

import { inngest } from "@/lib/inngest";
import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { blooioSendCardCarousel } from "@/lib/channels/blooio/client";

// ─── Types ────────────────────────────────────────────────────────────────────

type GeneratedCandidate = {
  name: string;
  reasoning: string;
};

type PlacesCandidate = {
  placeId: string;
  name: string;
  rating: number | null;
  reviewCount: number | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  photoUri: string | null;
  reviewsJson: string | null;
  websiteInsights: WebsiteInsights | null;
};

type WebsiteInsights = {
  url: string;
  style: string | null;
  specialties: string[];
  serviceArea: string | null;
  pricingSignals: string[];
  differentiators: string[];
  redFlags: string | null;
  rawSummary: string;
};

type ExtractedKpc = {
  key: string;
  label: string;
  evidence: string;
};

type KpcScoreLevel = "strong" | "mixed" | "weak" | "unknown";

type RankedProvider = {
  placeId: string;
  rank: number;
  reasoning: string;
  bestFor: string;
  tradeoff: string | null;
  kpcScores: Record<string, { score: KpcScoreLevel; evidence: string }>;
};

type EvaluationResult = {
  ranked: RankedProvider[];
  recommendationText: string;
};

export type StoredProviderResults = {
  kpcs: ExtractedKpc[];
  providers: Array<{
    rank: number;
    name: string;
    rating: number | null;
    reviewCount: number | null;
    photoUri: string | null;
    bestFor: string;
    tradeoff: string | null;
    kpcScores: Record<string, { score: KpcScoreLevel; evidence: string }>;
  }>;
  searchBrief: string;
  location: string;
  recommendationText: string;
};

// ─── Minimal Ctx for callClaude (pipeline runs outside the agent loop) ────────

function buildPipelineCtx(data: {
  conversationId: string;
  tenantId: string;
  actorId: string;
}) {
  return Object.freeze({
    conversationId: data.conversationId,
    mode: "homeowner_dm" as const,
    channel: "sms" as const,
    tenantId: data.tenantId,
    actorId: data.actorId,
    role: "homeowner" as const,
    participants: Object.freeze([]),
    scopedToProviderProfileId: null,
  });
}

const MIN_VERIFIED = 3;

// ─── Step 1: LLM candidate generation ────────────────────────────────────────

async function generateCandidates(
  searchBrief: string,
  location: string,
  ctx: ReturnType<typeof buildPipelineCtx>,
): Promise<GeneratedCandidate[]> {
  const result = await callClaude({
    model: CLAUDE_MAIN_AGENT,
    system: [
      "You are a knowledgeable home-services research assistant.",
      "Given a homeowner's request and location, suggest 8-10 specific, real provider businesses that could be a great fit.",
      "Focus on businesses that actually operate in or near the specified location.",
      "For each suggestion, include the full business name (as it would appear on Google) and a brief reason why they could be a good match.",
      "Respond ONLY with valid JSON: an array of objects with 'name' and 'reasoning' fields.",
      "Do NOT wrap the JSON in markdown code fences.",
    ].join("\n"),
    messages: [
      { role: "user", content: `Search brief: ${searchBrief}\nLocation: ${location}` },
    ],
    ctx,
    purpose: "tool_arg_gen",
    maxTokens: 2048,
  });

  try {
    const raw = (result.content ?? "").trim();
    const jsonStr = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item: unknown): item is GeneratedCandidate =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as GeneratedCandidate).name === "string" &&
          typeof (item as GeneratedCandidate).reasoning === "string",
      )
      .slice(0, 12);
  } catch {
    logger.warn("search_pipeline.candidate_gen_parse_failed");
    return [];
  }
}

// ─── Step 2: Google Places verification ──────────────────────────────────────

type GooglePlace = {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  nationalPhoneNumber?: string;
  rating?: number;
  userRatingCount?: number;
  websiteUri?: string;
  reviews?: Array<{ text?: { text?: string }; rating?: number }>;
  photos?: Array<{ name?: string }>;
  businessStatus?: string;
};

const FIELD_MASK = [
  "places.displayName", "places.formattedAddress", "places.nationalPhoneNumber",
  "places.rating", "places.userRatingCount", "places.websiteUri",
  "places.id", "places.reviews", "places.photos", "places.businessStatus",
].join(",");

async function searchPlaces(
  query: string,
  maxResults: number,
  key: string,
  center?: { lat: number; lng: number } | null,
): Promise<GooglePlace[]> {
  const body: Record<string, unknown> = { textQuery: query, maxResultCount: maxResults };
  if (center) {
    // 40km radius keeps results genuinely local to the requested area.
    body.locationBias = { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: 40000 } };
  }
  const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": FIELD_MASK,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) return [];
  const data = (await resp.json()) as { places?: GooglePlace[] };
  return data.places ?? [];
}

// Geocodes a free-text location to a lat/lng center. Best-effort; null on failure.
async function geocodeLocation(
  location: string,
  key: string,
): Promise<{ lat: number; lng: number } | null> {
  try {
    const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.location" },
      body: JSON.stringify({ textQuery: location, maxResultCount: 1 }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { places?: Array<{ location?: { latitude?: number; longitude?: number } }> };
    const loc = data.places?.[0]?.location;
    if (loc?.latitude != null && loc?.longitude != null) return { lat: loc.latitude, lng: loc.longitude };
    return null;
  } catch {
    return null;
  }
}

// Extracts a US state token (2-letter code) from a free-text location. Used as
// a LOOSE locality fallback only when geocoding fails. Returns null if absent.
function extractStateToken(location: string): string | null {
  const m = location.match(/\b([A-Z]{2})\b/);
  return m ? m[1]! : null;
}

// Decides locality. When a geo center exists, locationBias already constrained
// results to a local radius, so we trust it (a Decatur search may legitimately
// surface nearby Atlanta providers). Only when geocoding failed do we apply a
// loose state-level check, which won't reject valid nearby providers.
function placeIsInArea(
  formattedAddress: string | null | undefined,
  stateToken: string | null,
  hasCenter: boolean,
): boolean {
  if (hasCenter) return true;
  if (!stateToken || !formattedAddress) return true;
  return formattedAddress.toLowerCase().includes(stateToken.toLowerCase());
}

async function resolvePhotoUrl(photoName: string, key: string): Promise<string | null> {
  try {
    const url = `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=400&skipHttpRedirect=true&key=${key}`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { photoUri?: string };
    return data.photoUri ?? null;
  } catch {
    return null;
  }
}

function placesToCandidate(place: GooglePlace, photoUri: string | null): PlacesCandidate {
  return {
    placeId: place.id ?? "",
    name: place.displayName?.text ?? "Unknown",
    rating: place.rating ?? null,
    reviewCount: place.userRatingCount ?? null,
    phone: place.nationalPhoneNumber ?? null,
    website: place.websiteUri ?? null,
    address: place.formattedAddress ?? null,
    photoUri,
    reviewsJson: place.reviews?.length
      ? JSON.stringify(place.reviews.map((r) => ({ text: r.text?.text ?? "", rating: r.rating ?? null })))
      : null,
    websiteInsights: null,
  };
}

async function verifyCandidate(
  candidateName: string,
  location: string,
  key: string,
  center?: { lat: number; lng: number } | null,
  stateToken?: string | null,
): Promise<PlacesCandidate | null> {
  const query = `"${candidateName}" near ${location}`;
  const places = await searchPlaces(query, 3, key, center);

  const match = places.find((p) => {
    const name = p.displayName?.text?.toLowerCase() ?? "";
    const firstWord = candidateName.toLowerCase().split(" ")[0] ?? "";
    return name.includes(firstWord);
  }) ?? places[0];

  if (!match?.id) return null;
  if (match.businessStatus === "CLOSED_PERMANENTLY") return null;
  if (!placeIsInArea(match.formattedAddress, stateToken ?? null, Boolean(center))) return null;

  const photoUri = match.photos?.[0]?.name
    ? await resolvePhotoUrl(match.photos[0].name, key)
    : null;

  return placesToCandidate(match, photoUri);
}

async function fallbackPlacesSearch(
  searchBrief: string,
  location: string,
  key: string,
  limit = 8,
  center?: { lat: number; lng: number } | null,
  stateToken?: string | null,
): Promise<PlacesCandidate[]> {
  const query = `${searchBrief} near ${location}`;
  const places = await searchPlaces(query, limit, key, center);

  const results: PlacesCandidate[] = [];
  for (const place of places) {
    if (!place.id || place.businessStatus === "CLOSED_PERMANENTLY") continue;
    if (!placeIsInArea(place.formattedAddress, stateToken ?? null, Boolean(center))) continue;
    const photoUri = place.photos?.[0]?.name
      ? await resolvePhotoUrl(place.photos[0].name, key)
      : null;
    results.push(placesToCandidate(place, photoUri));
  }
  return results;
}

// ─── Step 4: Website scrubbing ───────────────────────────────────────────────

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function extractInterestingLinks(html: string, baseUrl: string): string[] {
  const pattern = /\b(service|about|portfolio|project|gallery|team|work|pricing|contact)/i;
  const linkRegex = /href=["']([^"'#]+)["']/gi;
  const seen = new Set<string>();
  const links: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const href = match[1];
    if (!href || href.startsWith("mailto:") || href.startsWith("tel:")) continue;
    try {
      const resolved = new URL(href, baseUrl);
      const base = new URL(baseUrl);
      if (resolved.origin !== base.origin) continue;
      const path = resolved.pathname + resolved.search;
      if (seen.has(path)) continue;
      seen.add(path);
      if (pattern.test(path) || pattern.test(href)) {
        links.push(resolved.toString());
      }
    } catch { /* skip */ }
  }
  return links.slice(0, 4);
}

async function fetchPage(url: string): Promise<{ html: string; text: string } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "VillageBot/1.0 (+https://village.example.com)" },
    });
    if (!resp.ok) return null;
    const html = await resp.text();
    return { html, text: stripHtmlToText(html).slice(0, 6000) };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function scrubWebsite(
  websiteUrl: string,
  searchBrief: string,
  ctx: ReturnType<typeof buildPipelineCtx>,
): Promise<WebsiteInsights | null> {
  let normalizedUrl: string;
  try {
    const raw = websiteUrl.trim();
    normalizedUrl = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    new URL(normalizedUrl);
  } catch {
    return null;
  }

  const homepage = await fetchPage(normalizedUrl);
  if (!homepage) return null;

  const internalLinks = extractInterestingLinks(homepage.html, normalizedUrl);
  const subPages = await Promise.allSettled(internalLinks.map(fetchPage));

  const allText = [`[Homepage - ${normalizedUrl}]\n${homepage.text}`];
  for (let i = 0; i < subPages.length; i++) {
    const r = subPages[i]!;
    if (r.status === "fulfilled" && r.value) {
      allText.push(`[${internalLinks[i]}]\n${r.value.text}`);
    }
  }

  const combinedText = allText.join("\n\n---\n\n").slice(0, 25000);

  const result = await callClaude({
    model: CLAUDE_MAIN_AGENT,
    system: [
      "You are researching a service provider's website to determine whether they are a good fit for a homeowner's needs.",
      "Analyze the website content and extract structured insights.",
      'Respond ONLY with valid JSON matching this schema:',
      '{',
      '  "style": "string or null",',
      '  "specialties": ["array of strings"],',
      '  "serviceArea": "string or null",',
      '  "pricingSignals": ["array of strings"],',
      '  "differentiators": ["array of strings"],',
      '  "redFlags": "string or null",',
      '  "rawSummary": "2-3 sentence summary of fit"',
      '}',
      "Do NOT wrap the JSON in markdown code fences.",
    ].join("\n"),
    messages: [
      { role: "user", content: `Homeowner's request: ${searchBrief}\n\n---\n\nWebsite content:\n${combinedText}` },
    ],
    ctx,
    purpose: "tool_arg_gen",
    maxTokens: 1024,
  });

  try {
    const raw = (result.content ?? "").trim();
    const jsonStr = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
    return {
      url: normalizedUrl,
      style: typeof parsed.style === "string" ? parsed.style : null,
      specialties: Array.isArray(parsed.specialties) ? parsed.specialties.filter((s): s is string => typeof s === "string") : [],
      serviceArea: typeof parsed.serviceArea === "string" ? parsed.serviceArea : null,
      pricingSignals: Array.isArray(parsed.pricingSignals) ? parsed.pricingSignals.filter((s): s is string => typeof s === "string") : [],
      differentiators: Array.isArray(parsed.differentiators) ? parsed.differentiators.filter((s): s is string => typeof s === "string") : [],
      redFlags: typeof parsed.redFlags === "string" ? parsed.redFlags : null,
      rawSummary: typeof parsed.rawSummary === "string" ? parsed.rawSummary : "",
    };
  } catch {
    return null;
  }
}

// ─── Step 5: KPC extraction ──────────────────────────────────────────────────

const DEFAULT_KPCS: ExtractedKpc[] = [
  { key: "high-rating", label: "Highly rated", evidence: "Strong Google rating and review volume" },
  { key: "responsive", label: "Quick to respond", evidence: "Available and responsive to inquiries" },
  { key: "trustworthy", label: "Trustworthy and reliable", evidence: "Positive review themes around reliability" },
];

async function extractKpcs(
  conversationSummary: string,
  searchBrief: string,
  ctx: ReturnType<typeof buildPipelineCtx>,
): Promise<ExtractedKpc[]> {
  if (conversationSummary.length < 20) return DEFAULT_KPCS;

  try {
    const result = await callClaude({
      model: CLAUDE_MAIN_AGENT,
      system: [
        "You extract a homeowner's personal purchase criteria from their conversation.",
        "Identify the 3-5 things they care about MOST when choosing a provider.",
        "Criteria should be SPECIFIC and PERSONAL, not generic.",
        'If they mention a bad past experience, that signals a criterion.',
        'Labels should be phrased as a positive trait a provider SHOULD have.',
        "Return ONLY valid JSON: an array of { key, label, evidence } objects.",
        "Do NOT wrap in markdown fences.",
      ].join("\n"),
      messages: [
        {
          role: "user",
          content: `Service needed: ${searchBrief}\n\nConversation:\n${conversationSummary}`,
        },
      ],
      ctx,
      purpose: "tool_arg_gen",
      maxTokens: 600,
    });

    const raw = (result.content ?? "").trim();
    const jsonStr = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_KPCS;

    return parsed
      .filter(
        (k: unknown): k is ExtractedKpc =>
          typeof k === "object" && k !== null &&
          typeof (k as ExtractedKpc).key === "string" &&
          typeof (k as ExtractedKpc).label === "string",
      )
      .slice(0, 5)
      .map((k) => ({
        key: k.key.trim().toLowerCase().replace(/\s+/g, "-"),
        label: k.label.trim(),
        evidence: typeof k.evidence === "string" ? k.evidence.trim() : "",
      }));
  } catch {
    return DEFAULT_KPCS;
  }
}

// ─── Step 6: Evaluation + ranking ────────────────────────────────────────────

async function evaluateCandidates(
  candidates: PlacesCandidate[],
  searchBrief: string,
  kpcs: ExtractedKpc[],
  ctx: ReturnType<typeof buildPipelineCtx>,
): Promise<EvaluationResult> {
  if (candidates.length === 0) {
    return {
      ranked: [],
      recommendationText:
        "I searched pretty thoroughly but couldn't find providers that meet your criteria in that area. Could you tell me more about what you're looking for, or try a nearby location?",
    };
  }

  const dossier = candidates
    .map((c, i) => {
      const sections: (string | null)[] = [
        `## Candidate ${i + 1}: ${c.name} (id: ${c.placeId})`,
        c.rating != null ? `Google rating: ${c.rating} (${c.reviewCount ?? 0} reviews)` : null,
        c.address ? `Address: ${c.address}` : null,
        c.phone ? `Phone: ${c.phone}` : null,
        c.website ? `Website: ${c.website}` : null,
      ];

      if (c.reviewsJson) {
        try {
          const reviews = JSON.parse(c.reviewsJson) as Array<{ text?: string; rating?: number }>;
          const snippets = reviews
            .filter((r) => r.text)
            .slice(0, 3)
            .map((r) => `  - "${(r.text ?? "").slice(0, 200)}" (${r.rating ?? "?"}★)`);
          if (snippets.length > 0) sections.push("Review excerpts:", ...snippets);
        } catch { /* skip */ }
      }

      if (c.websiteInsights) {
        const wi = c.websiteInsights;
        if (wi.rawSummary) sections.push(`Website summary: ${wi.rawSummary}`);
        if (wi.specialties.length > 0) sections.push(`Specialties: ${wi.specialties.join(", ")}`);
        if (wi.pricingSignals.length > 0) sections.push(`Pricing signals: ${wi.pricingSignals.join(", ")}`);
        if (wi.differentiators.length > 0) sections.push(`Differentiators: ${wi.differentiators.join(", ")}`);
        if (wi.redFlags) sections.push(`Concerns: ${wi.redFlags}`);
      }

      return sections.filter(Boolean).join("\n");
    })
    .join("\n\n---\n\n");

  const kpcSection = kpcs.length > 0
    ? kpcs.map((k) => `- ${k.key}: ${k.label} (${k.evidence})`).join("\n")
    : "(no personalized criteria, use your own judgment)";

  const kpcKeysList = kpcs.map((k) => `"${k.key}"`).join(", ") || '"high-rating", "responsive", "trustworthy"';

  const result = await callClaude({
    model: CLAUDE_MAIN_AGENT,
    system: [
      "You are the Village recommendation engine. Given research on multiple provider candidates, a homeowner's request, and their KPCs (key purchase criteria), do THREE things:",
      "",
      "1. RANK the top 3-4 candidates based on overall fit.",
      "2. SCORE each ranked candidate against EVERY KPC using: strong | mixed | weak | unknown.",
      "3. COMPOSE a natural recommendation message the homeowner will receive via text.",
      "",
      "Scoring rubric:",
      "- strong: clear evidence the provider excels on this criterion.",
      "- mixed: some positives and some negatives, or partial evidence.",
      "- weak: clear evidence the provider does NOT meet this criterion.",
      "- unknown: no evidence either way.",
      "",
      "Respond with valid JSON first, then the recommendation text after a separator.",
      "",
      "JSON format:",
      `[{`,
      `  "placeId": "the-id-from-candidate",`,
      `  "rank": 1,`,
      `  "reasoning": "...",`,
      `  "bestFor": "...",`,
      `  "tradeoff": "..." or null,`,
      `  "kpcScores": {`,
      `    ${kpcKeysList.split(", ")[0] ?? '"high-rating"'}: { "score": "strong", "evidence": "..." },`,
      `    ...one entry for every KPC key...`,
      `  }`,
      `}]`,
      "",
      "Then on a new line write: ---RECOMMENDATION---",
      "Then write the recommendation text.",
      "",
      "Recommendation style:",
      "- Write like a sharp, thoughtful neighbor who researched providers for a friend.",
      "- Lead with your strongest pick, then compare others naturally.",
      "- Use concrete evidence from reviews and website insights.",
      "- Mention tradeoffs when they exist.",
      "- Keep it readable over SMS, 3-4 short paragraphs.",
      "- NEVER use numbered lists or star ratings.",
      '- End with: "thumbs-up the card you like or just tell me the name. say NONE if you want more options."',
      '- NEVER use em-dashes. Use commas, periods, or "and" instead.',
    ].join("\n"),
    messages: [
      {
        role: "user",
        content: [
          "## Homeowner's request",
          searchBrief,
          "",
          "## Homeowner's KPCs",
          kpcSection,
          "",
          "## Candidate research",
          dossier,
        ].join("\n"),
      },
    ],
    ctx,
    purpose: "tool_arg_gen",
    maxTokens: 3000,
  });

  const fullText = (result.content ?? "").trim();
  const separatorIdx = fullText.indexOf("---RECOMMENDATION---");

  let ranked: RankedProvider[] = [];
  let recommendationText = fullText;

  if (separatorIdx !== -1) {
    const jsonPart = fullText.slice(0, separatorIdx).trim();
    recommendationText = fullText.slice(separatorIdx + "---RECOMMENDATION---".length).trim();

    try {
      const jsonMatch = jsonPart.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as Array<Record<string, unknown>>;

        ranked = parsed
          .filter((item) => typeof item === "object" && item !== null && "placeId" in item)
          .map((item) => ({
            placeId: String(item.placeId),
            rank: typeof item.rank === "number" ? item.rank : 0,
            reasoning: typeof item.reasoning === "string" ? item.reasoning : "",
            bestFor: typeof item.bestFor === "string" ? item.bestFor : "",
            tradeoff: typeof item.tradeoff === "string" ? item.tradeoff : null,
            kpcScores: parseKpcScores(item.kpcScores),
          }));
      }
    } catch (err) {
      logger.warn("search_pipeline.evaluate_parse_failed", { err: String(err) });
    }
  }

  // Reconcile IDs to real candidates
  const idSet = new Set(candidates.map((c) => c.placeId));
  const nameToId = new Map(candidates.map((c) => [c.name.toLowerCase(), c.placeId]));

  ranked = ranked
    .map((r) => {
      if (idSet.has(r.placeId)) return r;
      const nameMatch = nameToId.get(r.placeId.toLowerCase());
      if (nameMatch) return { ...r, placeId: nameMatch };
      return r;
    })
    .filter((r) => idSet.has(r.placeId));

  return { ranked, recommendationText };
}

function parseKpcScores(raw: unknown): Record<string, { score: KpcScoreLevel; evidence: string }> {
  if (!raw || typeof raw !== "object") return {};
  const entries: Record<string, { score: KpcScoreLevel; evidence: string }> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const entry = val as Record<string, unknown>;
    const score = String(entry.score ?? "unknown");
    if (score !== "strong" && score !== "mixed" && score !== "weak" && score !== "unknown") continue;
    entries[key] = { score, evidence: typeof entry.evidence === "string" ? entry.evidence : "" };
  }
  return entries;
}

// ─── Inngest function ─────────────────────────────────────────────────────────

export const searchLocalProviders = inngest.createFunction(
  {
    id: "search-local-providers",
    retries: 2,
    concurrency: [{ key: "event.data.conversationId", limit: 1 }],
  },
  { event: "comms/provider-search.requested" },
  async ({ event, step }) => {
    const {
      conversationId,
      searchBrief,
      location,
      actorId,
      tenantId,
      channel,
    } = event.data as {
      conversationId: string;
      searchBrief: string;
      location: string;
      actorId: string;
      tenantId: string;
      channel: string;
    };

    const ctx = buildPipelineCtx({ conversationId, tenantId, actorId });
    const key = env.GOOGLE_PLACES_API_KEY;
    const stateToken = extractStateToken(location);

    // ── Step 0: Geocode the location for geo-biased search ────────────
    const center = await step.run("geocode-location", async () => {
      if (!key) return null;
      return geocodeLocation(location, key);
    });

    // ── Step 1: LLM candidate generation ──────────────────────────────
    const llmCandidates = await step.run("generate-candidates", async () => {
      const candidates = await generateCandidates(searchBrief, location, ctx);
      logger.info("search_pipeline.candidates_generated", {
        conversationId,
        count: candidates.length,
        names: candidates.map((c) => c.name),
      });
      return candidates;
    });

    // ── Step 2: Verify each candidate via Google Places ───────────────
    const verified = await step.run("verify-candidates", async () => {
      if (!key || llmCandidates.length === 0) return [];
      const results = await Promise.allSettled(
        llmCandidates.map((c) => verifyCandidate(c.name, location, key, center, stateToken)),
      );
      const v = results
        .filter((r): r is PromiseFulfilledResult<PlacesCandidate | null> =>
          r.status === "fulfilled" && r.value !== null)
        .map((r) => r.value!);

      logger.info("search_pipeline.verification", {
        conversationId,
        generated: llmCandidates.length,
        verified: v.length,
      });
      return v;
    });

    // ── Step 3: Fallback text search if needed ────────────────────────
    const allCandidates = await step.run("fallback-search", async () => {
      const all = [...verified];
      if (all.length < MIN_VERIFIED && key) {
        const fallback = await fallbackPlacesSearch(searchBrief, location, key, 8, center, stateToken);
        const existingIds = new Set(all.map((p) => p.placeId));
        for (const fp of fallback) {
          if (!existingIds.has(fp.placeId)) {
            all.push(fp);
            existingIds.add(fp.placeId);
          }
        }
      }
      logger.info("search_pipeline.after_fallback", {
        conversationId,
        total: all.length,
      });
      return all;
    });

    if (allCandidates.length === 0) {
      await step.run("persist-no-results", async () => {
        await prisma.message.create({
          data: {
            conversationId,
            channel: channel === "email" ? "email" : "sms",
            direction: "outbound",
            authorActorId: actorId,
            status: "delivered",
            body: "I searched pretty thoroughly but couldn't find providers that meet your criteria in that area. Could you tell me more about what you're looking for, or try a nearby location?",
          },
        });
      });
      return { status: "no_results" as const };
    }

    // ── Step 4: Website scrubbing ─────────────────────────────────────
    const withInsights = await step.run("scrub-websites", async () => {
      const results = await Promise.allSettled(
        allCandidates.map((c) =>
          c.website ? scrubWebsite(c.website, searchBrief, ctx) : Promise.resolve(null),
        ),
      );
      return allCandidates.map((c, i) => ({
        ...c,
        websiteInsights: results[i]?.status === "fulfilled" ? results[i].value : null,
      }));
    });

    // ── Step 5: KPC extraction ────────────────────────────────────────
    const kpcs = await step.run("extract-kpcs", async () => {
      const recentMessages = await prisma.message.findMany({
        where: { conversationId, direction: "inbound" },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { body: true },
      });
      const summary = recentMessages
        .reverse()
        .map((m) => m.body ?? "")
        .filter(Boolean)
        .join(" | ");
      return extractKpcs(summary, searchBrief, ctx);
    });

    // ── Step 6: Evaluation + ranking ──────────────────────────────────
    const evaluation = await step.run("evaluate-rank", async () => {
      return evaluateCandidates(withInsights, searchBrief, kpcs, ctx);
    });

    if (evaluation.ranked.length === 0) {
      await step.run("persist-no-ranked", async () => {
        await prisma.message.create({
          data: {
            conversationId,
            channel: channel === "email" ? "email" : "sms",
            direction: "outbound",
            authorActorId: actorId,
            status: "delivered",
            body: evaluation.recommendationText,
          },
        });
      });
      return { status: "no_ranked" as const };
    }

    // ── Step 7: Store results + deliver ───────────────────────────────
    await step.run("store-and-deliver", async () => {
      const top = evaluation.ranked.slice(0, 3);
      const topCandidates = top.map((r) => {
        const c = withInsights.find((p) => p.placeId === r.placeId) ?? withInsights[0]!;
        return { ...c, ...r };
      });

      // Store in ConversationContext
      const providerResults: StoredProviderResults = {
        kpcs,
        providers: topCandidates.map((r) => ({
          rank: r.rank,
          name: r.name,
          rating: r.rating,
          reviewCount: r.reviewCount,
          photoUri: r.photoUri,
          bestFor: r.bestFor,
          tradeoff: r.tradeoff,
          kpcScores: r.kpcScores,
        })),
        searchBrief,
        location,
        recommendationText: evaluation.recommendationText,
      };

      const existing = await prisma.conversationContext.findUnique({
        where: { conversationId },
        select: { collectedFacts: true },
      });
      const existingFacts =
        existing?.collectedFacts && typeof existing.collectedFacts === "object" && !Array.isArray(existing.collectedFacts)
          ? (existing.collectedFacts as Record<string, unknown>)
          : {};

      await prisma.conversationContext.upsert({
        where: { conversationId },
        create: { conversationId, collectedFacts: { ...existingFacts, provider_results: providerResults }, pendingAsks: [] },
        update: { collectedFacts: { ...existingFacts, provider_results: providerResults } },
      });

      // ConversationNeed
      let needId: string | null = null;
      try {
        const need = await prisma.conversationNeed.findFirst({
          where: { conversationId, status: { not: "closed" } },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        });
        needId = need?.id ?? null;
        if (!needId) {
          const created = await prisma.conversationNeed.create({
            data: { conversationId, category: searchBrief.slice(0, 100), status: "active" },
            select: { id: true },
          });
          needId = created.id;
        }
      } catch { /* non-fatal */ }

      // Deliver
      if (channel === "email") {
        await prisma.message.create({
          data: {
            conversationId,
            channel: "email",
            direction: "outbound",
            authorActorId: actorId,
            status: "delivered",
            body: evaluation.recommendationText,
          },
        });
      } else {
        // SMS: send card carousel + recommendation text
        try {
          const fromPhone = env.BLOOIO_DEFAULT_NUMBER;
          const participant = await prisma.conversationParticipant.findFirst({
            where: { conversationId, actorId, removedAt: null },
            select: { phoneE164: true },
          });
          const toPhone = participant?.phoneE164;

          if (fromPhone && toPhone) {
            const v = Date.now().toString(36);
            const base = env.APP_URL;

            const cardImageUrls = [
              `${base}/api/cards/homeowner/instructions?cid=${conversationId}&v=${v}`,
              ...topCandidates.map((r) => `${base}/api/cards/homeowner/hero?cid=${conversationId}&rank=${r.rank}&v=${v}`),
              `${base}/api/cards/homeowner/rubric?cid=${conversationId}&v=${v}`,
            ];

            await blooioSendCardCarousel({
              fromPhoneE164: fromPhone,
              toPhoneE164: toPhone,
              cardImageUrls,
              trailingText: evaluation.recommendationText,
            });
          }
        } catch (err) {
          logger.warn("search_pipeline.carousel_failed", { err: String(err) });
        }

        await prisma.message.create({
          data: {
            conversationId,
            channel: "sms",
            direction: "outbound",
            authorActorId: actorId,
            status: "delivered",
            body: evaluation.recommendationText,
          },
        });
      }

      if (needId) {
        await prisma.conversationNeed.update({
          where: { id: needId },
          data: { status: "cards_sent" },
        }).catch(() => {});
      }
    });

    return {
      status: "delivered" as const,
      rankedCount: evaluation.ranked.length,
    };
  },
);
