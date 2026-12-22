// GET /api/cards/prospect/reviews/<token>
//
// Reviews card for a prospect (text-first onboarding): their Google rating and
// review count against the top pros nearby, re-fetched live from Places on
// every render (only the place id and search phrase are stored).
// 450×600 portrait PNG rendered with @vercel/og.

import { ImageResponse } from "@vercel/og";
import type { NextRequest } from "next/server";

import { prisma } from "@/lib/prisma";
import { buildReviewsReport } from "@/lib/prospect/reviews-report";
import type { BusinessPlace } from "@/lib/prospect/google";
import {
  CardFooterSignature,
  FONT_BODY,
  FONT_DISPLAY,
  VILLAGE,
  loadVillageFonts,
  renderCardWithFallback,
} from "../../../homeowner/_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function Row({
  label,
  place,
  maxReviews,
  highlight,
}: {
  label: string;
  place: BusinessPlace;
  maxReviews: number;
  highlight: boolean;
}) {
  const pct = maxReviews > 0 ? Math.max(4, Math.round((place.reviewCount / maxReviews) * 100)) : 4;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "6px",
        padding: "10px 12px",
        borderRadius: "14px",
        background: highlight ? VILLAGE.sageLight : "transparent",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span
          style={{
            fontSize: 15,
            fontWeight: highlight ? 800 : 600,
            color: VILLAGE.charcoal,
            fontFamily: highlight ? FONT_DISPLAY : FONT_BODY,
            maxWidth: "190px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {label}
        </span>
        <span style={{ display: "flex", alignItems: "center", fontSize: 14, color: VILLAGE.appTextMuted, fontFamily: FONT_BODY }}>
          <svg width={13} height={13} viewBox="0 0 24 24" style={{ marginRight: "4px" }}>
            <path
              d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"
              fill={VILLAGE.goldStar}
            />
          </svg>
          {`${place.rating?.toFixed(1) ?? "-"} · ${place.reviewCount} reviews`}
        </span>
      </div>
      <div style={{ display: "flex", height: "8px", borderRadius: "999px", background: VILLAGE.lightGray }}>
        <div
          style={{
            display: "flex",
            width: `${pct}%`,
            height: "8px",
            borderRadius: "999px",
            background: highlight ? VILLAGE.accentDeep : VILLAGE.accent,
          }}
        />
      </div>
    </div>
  );
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await params;
  const draft = await prisma.providerSignupDraft
    .findUnique({
      where: { reviewsCardToken: token },
      select: { googlePlaceId: true, reviewsQuery: true },
    })
    .catch(() => null);
  if (!draft?.googlePlaceId || !draft.reviewsQuery) {
    return new Response("Not found", { status: 404 });
  }
  const report = await buildReviewsReport(draft.googlePlaceId, draft.reviewsQuery);
  if (!report) return new Response("Listing unavailable", { status: 502 });

  const fonts = await loadVillageFonts();
  const rows = [
    ...report.top.map((p) => ({ label: p.name, place: p, highlight: false })),
    { label: "You", place: report.mine, highlight: true },
  ];
  const maxReviews = Math.max(...rows.map((r) => r.place.reviewCount), 1);
  const headline =
    report.reviewsToMatch > 0
      ? `${report.reviewsToMatch} more reviews to match the top pros nearby`
      : "You're level with the top pros";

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
              padding: "24px",
              background: `linear-gradient(180deg, #0B3A2A 0%, ${VILLAGE.charcoal} 100%)`,
              fontFamily: FONT_BODY,
            }}
          >
            <span
              style={{
                fontSize: 30,
                fontWeight: 800,
                lineHeight: 1.1,
                color: VILLAGE.white,
                fontFamily: FONT_DISPLAY,
                letterSpacing: "-0.02em",
              }}
            >
              {headline}
            </span>
            <span style={{ fontSize: 15, color: "rgba(255,255,255,0.75)", marginTop: "8px" }}>
              {`Searching "${report.query}"`}
            </span>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                marginTop: "18px",
                padding: "12px",
                borderRadius: "20px",
                background: VILLAGE.white,
              }}
            >
              {rows.map((r) => (
                <Row key={r.place.placeId} label={r.label} place={r.place} maxReviews={maxReviews} highlight={r.highlight} />
              ))}
              <div
                style={{
                  display: "flex",
                  marginTop: "8px",
                  padding: "10px 12px",
                  borderRadius: "12px",
                  background: VILLAGE.sageLight,
                  fontSize: 14,
                  fontWeight: 600,
                  color: VILLAGE.sageDark,
                }}
              >
                Village asks every customer for a review after they pay.
              </div>
            </div>
            <div style={{ display: "flex", flex: 1 }} />
            <CardFooterSignature caption="Ratings and reviews: Google" tone="dark" />
          </div>
        ),
        { width: 450, height: 600, fonts },
      ),
    { routeTag: "prospect-reviews", cacheControl: "private, max-age=300" },
  );
}
