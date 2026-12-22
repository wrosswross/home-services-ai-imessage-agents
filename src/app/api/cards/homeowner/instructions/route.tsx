// GET /api/cards/homeowner/instructions?cid=...&v=...
//
// "Your pros, scored on what matters to you" intro card.
// 450×600 portrait PNG rendered with @vercel/og.

import { ImageResponse } from "@vercel/og";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import type { StoredProviderResults } from "@/lib/tools/homeowner/find-local-pros";
import {
  CardFooterSignature,
  FONT_BODY,
  FONT_DISPLAY,
  FullLogotype,
  VILLAGE,
  loadVillageFonts,
  renderCardWithFallback,
} from "../_shared";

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

  const { kpcs } = results;
  const displayKpcs = kpcs.slice(0, 3);
  const kpcSummary = displayKpcs.map((k) => k.label.toLowerCase()).join(", ");
  const hasKpcs = displayKpcs.length > 0;

  const fonts = await loadVillageFonts();

  return renderCardWithFallback(
    () =>
      new ImageResponse(
        (
          <div
            style={{
              width: "450px",
              height: "600px",
              background: `linear-gradient(180deg, ${VILLAGE.white} 0%, ${VILLAGE.sageLight} 100%)`,
              display: "flex",
              flexDirection: "column",
              padding: "28px",
              borderRadius: "24px",
              border: `1px solid ${VILLAGE.appBorder}`,
              fontFamily: FONT_BODY,
            }}
          >
            {/* Brand lockup */}
            <FullLogotype width={140} />

            {/* Headline */}
            <div style={{ display: "flex", flexDirection: "column", gap: "12px", marginTop: "28px" }}>
              <span
                style={{
                  fontSize: 32,
                  fontWeight: 800,
                  color: VILLAGE.charcoal,
                  lineHeight: 1.15,
                  letterSpacing: "-0.02em",
                  fontFamily: FONT_DISPLAY,
                }}
              >
                {hasKpcs
                  ? "Your pros, scored on what matters to you"
                  : "How to pick your pro"}
              </span>
              <span
                style={{
                  fontSize: 18,
                  color: VILLAGE.appTextMuted,
                  lineHeight: 1.4,
                  fontFamily: FONT_BODY,
                }}
              >
                {hasKpcs
                  ? `We scored your options on ${kpcSummary}. Swipe to compare.`
                  : "Swipe through the cards and pick the provider that feels right for your job."}
              </span>
            </div>

            {/* KPC pills */}
            {hasKpcs && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "20px", flexShrink: 0 }}>
                {displayKpcs.map((kpc) => (
                  <div
                    key={kpc.key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      padding: "8px 14px",
                      background: VILLAGE.white,
                      border: `1px solid ${VILLAGE.appBorder}`,
                      borderRadius: "999px",
                    }}
                  >
                    <span
                      style={{
                        fontSize: 14,
                        color: VILLAGE.charcoal,
                        fontWeight: 600,
                        fontFamily: FONT_BODY,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        maxWidth: "320px",
                      }}
                    >
                      {kpc.label}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* CTA box */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                marginTop: "auto",
                flexShrink: 0,
                padding: "16px 18px",
                background: VILLAGE.white,
                border: `1px solid ${VILLAGE.appBorder}`,
                borderRadius: "16px",
              }}
            >
              <span
                style={{
                  fontSize: 16,
                  color: VILLAGE.charcoal,
                  fontWeight: 700,
                  fontFamily: FONT_DISPLAY,
                }}
              >
                To choose:
              </span>
              <span style={{ fontSize: 15, color: VILLAGE.appText, fontFamily: FONT_BODY }}>
                the card you like, or text the name
              </span>
              <span style={{ fontSize: 15, color: VILLAGE.appTextMuted, fontFamily: FONT_BODY }}>
                Say NONE for more options
              </span>
            </div>

            <div style={{ marginTop: "14px", display: "flex" }}>
              <CardFooterSignature caption={hasKpcs ? "Personalized for you" : "Tap a card you like"} />
            </div>
          </div>
        ),
        { width: 450, height: 600, fonts },
      ),
    { routeTag: "instructions", cacheControl: "public, max-age=3600" },
  );
}
