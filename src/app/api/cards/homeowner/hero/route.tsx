// GET /api/cards/homeowner/hero?cid=...&rank=1&v=...
//
// One hero card per ranked provider. 450×600 portrait PNG.
// Photo band top ~63%, white info panel bottom, overlapping for depth.

import { ImageResponse } from "@vercel/og";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { StoredProviderResults } from "@/lib/tools/homeowner/find-local-pros";
import {
  CardFooterSignature,
  FONT_BODY,
  FONT_DISPLAY,
  Stars,
  VILLAGE,
  loadVillageFonts,
  renderCardWithFallback,
  scoreColor,
} from "../_shared";

// Layout constants: photo top 63%, info panel starts 40px into the photo
// for the "slides up" depth effect from the reference designs.
const PHOTO_HEIGHT = 380;
const INFO_TOP = 340;

export async function GET(request: NextRequest): Promise<Response> {
  const cid   = request.nextUrl.searchParams.get("cid");
  const rankP = request.nextUrl.searchParams.get("rank");
  if (!cid || !rankP) return new Response("Missing cid or rank", { status: 400 });

  const rank = parseInt(rankP, 10);
  if (!Number.isFinite(rank) || rank < 1 || rank > 10) {
    return new Response("Invalid rank", { status: 400 });
  }

  const row = await prisma.conversationContext.findUnique({
    where: { conversationId: cid },
    select: { collectedFacts: true },
  }).catch(() => null);

  const facts = row?.collectedFacts as Record<string, unknown> | null;
  const results = facts?.provider_results as StoredProviderResults | undefined;
  if (!results) return new Response("No provider results", { status: 400 });

  const provider = results.providers.find((p) => p.rank === rank);
  if (!provider) return new Response("Provider not found", { status: 400 });

  const chips = results.kpcs.slice(0, 4).map((kpc) => {
    const raw = provider.kpcScores[kpc.key];
    const score = typeof raw === "object" && raw !== null && "score" in raw
      ? String((raw as { score: string }).score)
      : typeof raw === "string" ? raw : "unknown";
    return { label: kpc.label, score };
  });

  const fonts = await loadVillageFonts();

  return renderCardWithFallback(
    () =>
      new ImageResponse(
        (
          <div
            style={{
              width: "450px",
              height: "600px",
              display: "flex",
              flexDirection: "column",
              position: "relative",
              overflow: "hidden",
              fontFamily: FONT_BODY,
              borderRadius: "24px",
              background: VILLAGE.white,
              border: `1px solid ${VILLAGE.appBorder}`,
            }}
          >
            {/* ── Photo band ─────────────────────────────────────────── */}
            {provider.photoUri ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={provider.photoUri}
                alt={provider.name}
                width={450}
                height={PHOTO_HEIGHT}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "450px",
                  height: `${PHOTO_HEIGHT}px`,
                  objectFit: "cover",
                }}
              />
            ) : (
              <div
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "450px",
                  height: `${PHOTO_HEIGHT}px`,
                  background: `linear-gradient(135deg, ${VILLAGE.sageDark} 0%, ${VILLAGE.charcoal} 100%)`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              />
            )}

            {/* ── Rank badge ─────────────────────────────────────────── */}
            <div
              style={{
                position: "absolute",
                top: "18px",
                left: "18px",
                width: "44px",
                height: "44px",
                borderRadius: "12px",
                background: VILLAGE.white,
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                fontSize: 20,
                fontWeight: 800,
                color: VILLAGE.sageDark,
                fontFamily: FONT_DISPLAY,
                boxShadow: "0 2px 8px rgba(15, 42, 31, 0.15)",
              }}
            >
              #{rank}
            </div>

            {/* ── White info panel ───────────────────────────────────── */}
            <div
              style={{
                position: "absolute",
                top: `${INFO_TOP}px`,
                left: 0,
                right: 0,
                bottom: 0,
                background: VILLAGE.white,
                borderTopLeftRadius: "24px",
                borderTopRightRadius: "24px",
                padding: "22px 24px 20px",
                display: "flex",
                flexDirection: "column",
                boxShadow: "0 -8px 24px rgba(15, 42, 31, 0.08)",
              }}
            >
              {/* Provider name */}
              <span
                style={{
                  fontSize: 26,
                  color: VILLAGE.charcoal,
                  fontWeight: 800,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  letterSpacing: "-0.02em",
                  fontFamily: FONT_DISPLAY,
                  lineHeight: 1.1,
                }}
              >
                {provider.name}
              </span>

              {/* Rating row */}
              <div style={{ display: "flex", alignItems: "center", marginTop: "8px" }}>
                <Stars rating={provider.rating} size={16} />
                <span
                  style={{
                    marginLeft: "8px",
                    fontSize: 15,
                    color: VILLAGE.appTextMuted,
                    fontWeight: 600,
                    fontFamily: FONT_BODY,
                  }}
                >
                  {provider.rating != null
                    ? `${provider.rating.toFixed(1)} (${provider.reviewCount ?? 0})`
                    : `${provider.reviewCount ?? 0} reviews`}
                </span>
              </div>

              {/* KPC chips */}
              {chips.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "14px" }}>
                  {chips.map((chip) => (
                    <div
                      key={chip.label}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        background: VILLAGE.cream,
                        border: `1px solid ${VILLAGE.lightGray}`,
                        borderRadius: "999px",
                        padding: "5px 10px",
                      }}
                    >
                      <div
                        style={{
                          width: "9px",
                          height: "9px",
                          borderRadius: "999px",
                          background: scoreColor(chip.score),
                          flexShrink: 0,
                        }}
                      />
                      <span
                        style={{
                          fontSize: 12,
                          color: VILLAGE.charcoal,
                          fontWeight: 600,
                          fontFamily: FONT_BODY,
                        }}
                      >
                        {chip.label}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Footer */}
              <div style={{ marginTop: "auto", display: "flex", width: "100%" }}>
                <CardFooterSignature caption="Scored on your priorities" />
              </div>
            </div>
          </div>
        ),
        { width: 450, height: 600, fonts },
      ),
    { routeTag: "hero", cacheControl: "public, max-age=3600" },
  );
}
