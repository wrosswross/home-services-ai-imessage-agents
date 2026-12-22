// GET /api/cards/homeowner/rubric?cid=...&v=...
//
// "How they compare" KPC matrix card. 450×600 portrait PNG.

import { ImageResponse } from "@vercel/og";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { StoredProviderResults } from "@/lib/tools/homeowner/find-local-pros";
import {
  CardFooterSignature,
  FONT_BODY,
  FONT_DISPLAY,
  ScoreCheck,
  ScoreX,
  VILLAGE,
  loadVillageFonts,
  renderCardWithFallback,
  scoreColor,
} from "../_shared";

function initialFromName(name: string): string {
  const stripped = name.replace(/[^A-Za-z0-9 ]/g, "").trim();
  return (stripped[0] ?? "?").toUpperCase();
}

function truncateName(name: string, maxLen: number): string {
  if (name.length <= maxLen) return name;
  return `${name.slice(0, maxLen - 1).trimEnd()}\u2026`;
}

export async function GET(request: NextRequest): Promise<Response> {
  const cid = request.nextUrl.searchParams.get("cid");
  if (!cid) return new Response("Missing cid", { status: 400 });

  const row = await prisma.conversationContext.findUnique({
    where: { conversationId: cid },
    select: { collectedFacts: true },
  }).catch(() => null);

  const facts = row?.collectedFacts as Record<string, unknown> | null;
  const results = facts?.provider_results as StoredProviderResults | undefined;
  if (!results) return new Response("No provider results", { status: 400 });

  const displayKpcs = results.kpcs.slice(0, 5);
  const providers   = results.providers.slice(0, 3);

  const COL_WIDTH  = 60;
  const LABEL_WIDTH = 450 - 48 - COL_WIDTH * providers.length;

  const rows = providers.map((p) => ({
    initial:   initialFromName(p.name),
    shortName: truncateName(p.name, 18),
    kpcScores: p.kpcScores,
  }));

  const fonts = await loadVillageFonts();

  return renderCardWithFallback(
    () =>
      new ImageResponse(
        (
          <div
            style={{
              width: "450px",
              height: "600px",
              background: `linear-gradient(180deg, ${VILLAGE.white} 0%, ${VILLAGE.cream} 100%)`,
              display: "flex",
              flexDirection: "column",
              padding: "28px 24px",
              fontFamily: FONT_BODY,
              borderRadius: "24px",
              border: `1px solid ${VILLAGE.appBorder}`,
            }}
          >
            {/* Header */}
            <div style={{ display: "flex", flexDirection: "column", marginBottom: "20px" }}>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  textTransform: "uppercase",
                  letterSpacing: "0.18em",
                  color: VILLAGE.accentDeep,
                  marginBottom: "6px",
                  fontFamily: FONT_DISPLAY,
                }}
              >
                Your priorities
              </span>
              <span
                style={{
                  fontSize: 26,
                  fontWeight: 800,
                  color: VILLAGE.charcoal,
                  letterSpacing: "-0.02em",
                  lineHeight: 1.15,
                  fontFamily: FONT_DISPLAY,
                }}
              >
                How they compare
              </span>
            </div>

            {/* Column headers */}
            <div
              style={{
                display: "flex",
                alignItems: "flex-end",
                paddingBottom: "12px",
                borderBottom: `1px solid ${VILLAGE.lightGray}`,
                marginBottom: "4px",
              }}
            >
              <div style={{ width: `${LABEL_WIDTH}px`, flexShrink: 0 }} />
              {rows.map((row, idx) => (
                <div
                  key={`${row.shortName}-${idx}`}
                  style={{
                    width: `${COL_WIDTH}px`,
                    flexShrink: 0,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: "4px",
                  }}
                >
                  <div
                    style={{
                      width: "30px",
                      height: "30px",
                      borderRadius: "10px",
                      background: VILLAGE.sageLight,
                      border: `1px solid ${VILLAGE.appBorder}`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 13,
                      fontWeight: 800,
                      color: VILLAGE.sageDark,
                      fontFamily: FONT_DISPLAY,
                    }}
                  >
                    {row.initial}
                  </div>
                  <span
                    style={{
                      fontSize: 9,
                      fontWeight: 600,
                      color: VILLAGE.appTextMuted,
                      textTransform: "uppercase",
                      letterSpacing: "0.05em",
                      textAlign: "center",
                      lineHeight: 1.2,
                      fontFamily: FONT_BODY,
                      maxWidth: `${COL_WIDTH - 6}px`,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {row.shortName}
                  </span>
                </div>
              ))}
            </div>

            {/* KPC rows */}
            <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
              {displayKpcs.map((kpc, ki) => (
                <div
                  key={kpc.key}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    padding: "14px 0",
                    borderBottom:
                      ki < displayKpcs.length - 1
                        ? `1px solid ${VILLAGE.lightGray}`
                        : "none",
                  }}
                >
                  {/* Label */}
                  <div
                    style={{
                      width: `${LABEL_WIDTH}px`,
                      flexShrink: 0,
                      display: "flex",
                      alignItems: "center",
                    }}
                  >
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: VILLAGE.charcoal,
                        fontFamily: FONT_BODY,
                        lineHeight: 1.25,
                        overflow: "hidden",
                        display: "-webkit-box",
                        WebkitBoxOrient: "vertical",
                        WebkitLineClamp: 2,
                      }}
                    >
                      {kpc.label}
                    </span>
                  </div>

                  {/* Score circles */}
                  {rows.map((row, idx) => {
                    const rawScore = row.kpcScores[kpc.key];
                    const score = typeof rawScore === "object" && rawScore !== null && "score" in rawScore
                      ? String((rawScore as { score: string }).score)
                      : typeof rawScore === "string" ? rawScore : "unknown";
                    const normalizedScore = score === "strong" ? "yes" : score === "weak" ? "no" : score === "mixed" ? "partial" : score;
                    const color = scoreColor(score);
                    return (
                      <div
                        key={`${row.shortName}-${idx}`}
                        style={{
                          width: `${COL_WIDTH}px`,
                          flexShrink: 0,
                          display: "flex",
                          justifyContent: "center",
                        }}
                      >
                        <div
                          style={{
                            width: "24px",
                            height: "24px",
                            borderRadius: "999px",
                            background: color,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {(normalizedScore === "yes" || normalizedScore === "strong") ? (
                            <ScoreCheck size={14} />
                          ) : (normalizedScore === "no" || normalizedScore === "weak") ? (
                            <ScoreX size={12} />
                          ) : (
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: 800,
                                color: VILLAGE.white,
                                fontFamily: FONT_DISPLAY,
                                lineHeight: 1,
                              }}
                            >
                              {(normalizedScore === "partial" || normalizedScore === "mixed") ? "~" : "?"}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* Legend */}
            <div style={{ display: "flex", gap: "14px", marginTop: "12px", marginBottom: "8px" }}>
              {[
                { label: "Strong",  color: VILLAGE.scoreStrong  },
                { label: "Mixed",   color: VILLAGE.scoreMixed   },
                { label: "Weak",    color: VILLAGE.scoreWeak    },
                { label: "Unknown", color: VILLAGE.scoreUnknown },
              ].map((item) => (
                <div key={item.label} style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                  <div
                    style={{
                      width: "9px",
                      height: "9px",
                      borderRadius: "999px",
                      background: item.color,
                    }}
                  />
                  <span style={{ fontSize: 11, color: VILLAGE.appTextMuted, fontWeight: 500, fontFamily: FONT_BODY }}>
                    {item.label}
                  </span>
                </div>
              ))}
            </div>

            <CardFooterSignature caption="Based on reviews, websites &amp; public data" />
          </div>
        ),
        { width: 450, height: 600, fonts },
      ),
    { routeTag: "rubric", cacheControl: "public, max-age=3600" },
  );
}
