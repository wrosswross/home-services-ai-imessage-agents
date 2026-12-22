// "Where are my leads coming from?" (chat card): leads this month so far,
// booked of all leads and the book rate,
// and the top sources with booked, closed and still open. Numbers come from
// village's leads report; this only shapes them. Not a lead is never counted.

import { cardMoney } from "@/lib/tools/shared/card-format";
import { cardText, type CardCopyKey, type CardLanguage } from "@/lib/tools/shared/card-copy";
import { card } from "@/lib/tools/shared/card";
import type { FunnelCard } from "@/lib/tools/shared/card-payload";
import { monthName } from "@/lib/tools/shared/metric-cards";
import type { LeadFunnel } from "@/lib/village/lead-funnel-client";

const SOURCE_KEY: Record<string, CardCopyKey> = {
  instant_quote: "sourceInstantQuote",
  booking_request: "sourceBookingRequest",
  text: "sourceText",
  door_knock: "sourceDoorKnock",
  phone_call: "sourcePhoneCall",
  referral: "sourceReferral",
  lead_ad: "sourceLeadAd",
  // Village splits lead ads by app: two sources, like Analytics.
  facebook_ad: "sourceFacebookAd",
  instagram_ad: "sourceInstagramAd",
  google_lsa: "sourceGoogleLsa",
  manual: "sourceManual",
};

/** The card can show five sources; the rest live on Analytics. */
const MAX_SOURCES = 5;

export function leadSourceLabel(source: string, language: CardLanguage = "en"): string {
  const key = SOURCE_KEY[source];
  return key ? cardText(language, key) : source.replace(/_/g, " ");
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Sources with the most leads first, then the most booked. */
function topSources(funnel: LeadFunnel) {
  return [...funnel.bySource]
    .filter((s) => s.leads > 0)
    .sort((a, b) => b.leads - a.leads || b.booked - a.booked || a.source.localeCompare(b.source));
}

/**
 * The funnel card, or null with no leads in the period: the app would show
 * "0 booked of 0", so the reply says village's "No leads in this period"
 * instead, the same as the Analytics Leads tab.
 */
export function buildLeadFunnelCard(funnel: LeadFunnel, language: CardLanguage = "en"): FunnelCard | null {
  if (funnel.leads === 0) return null;
  const month = monthName(`${funnel.monthKey}-01`, language);
  return card("funnel", {
    label: cardText(language, "leadsLabel"),
    periodLabel: cardText(language, "monthSoFar", { month: language === "en" ? month : capitalize(month) }),
    leads: funnel.leads,
    booked: funnel.booked,
    bookRatePercent: funnel.bookRatePercent,
    sources: topSources(funnel)
      .slice(0, MAX_SOURCES)
      .map((s) => ({
        label: leadSourceLabel(s.source, language),
        leads: s.leads,
        booked: s.booked,
        closed: s.closed,
      })),
    open: { screen: "analytics_leads" },
    ...(funnel.closed > 0
      ? {
          quickReply: {
            label: cardText(language, "whyClosedLabel"),
            prompt: cardText(language, "whyClosedPrompt"),
          },
        }
      : {}),
  });
}

const REASON_TEXT: Record<string, string> = {
  price: "price too high",
  competitor: "went with someone else",
  timing: "timing",
  other: "other",
  unspecified: "no reason given",
};

/** The same numbers in words, so Vinny's reply matches the card. */
export function leadFunnelLines(funnel: LeadFunnel): string[] {
  const month = monthName(`${funnel.monthKey}-01`);
  if (funnel.leads === 0) {
    const lines = [`No leads in this period (${month} so far, from ${funnel.from.slice(0, 10)}).`];
    if (funnel.notLeads > 0) lines.push(`Not leads (left out of every count): ${funnel.notLeads}.`);
    return lines;
  }
  const lines = [
    `Leads, ${month} so far (from ${funnel.from.slice(0, 10)}): ${funnel.leads} leads, ${funnel.quoted} got a quote, ${funnel.booked} booked.`,
    funnel.bookRatePercent === null ? "Book rate: no leads yet." : `Book rate: ${funnel.bookRatePercent}%.`,
    `Still open: ${funnel.stillOpen}, worth ${cardMoney(funnel.stillOpenValueCents)} if they book.`,
    `Closed: ${funnel.closed} (${funnel.closeReasons.declined} declined, ${funnel.closeReasons.unresponsive} unresponsive).`,
    `Collected from these leads: ${cardMoney(funnel.collectedCents)}.`,
  ];
  const sources = topSources(funnel);
  if (sources.length > 0) {
    lines.push("By source (booked / closed / still open of leads):");
    for (const s of sources) {
      lines.push(`- ${leadSourceLabel(s.source)}: ${s.booked} / ${s.closed} / ${s.stillOpen} of ${s.leads}`);
    }
  }
  const declined = Object.entries(funnel.closeReasons.declinedBy).filter(([, n]) => n > 0);
  if (declined.length > 0) {
    lines.push(`Why declined: ${declined.map(([reason, n]) => `${REASON_TEXT[reason] ?? reason} ${n}`).join(", ")}.`);
  }
  if (funnel.notLeads > 0) lines.push(`Not leads (left out of every count): ${funnel.notLeads}.`);
  return lines;
}
