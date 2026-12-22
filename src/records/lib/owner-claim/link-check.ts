import "server-only";

import { GROWTH_JOB_STATUSES } from "@/records/lib/growth/growth-moves";
import { PRINT_FACTS } from "@/records/lib/growth/print-facts";
import { CLAIM_LINK_TTL_DAYS } from "@/records/lib/owner-claim/token";
import { prisma } from "@/records/lib/prisma";
import { publicStorefrontUrl } from "@/records/lib/share-link";
import { sumStorefrontPageViews } from "@/records/lib/storefront/pageviews";
import { isMinorStorefrontPublishable } from "@/records/lib/storefront/public-data";
import { bookingPageQrImageUrl } from "@/records/lib/storefront/qr-code";

// "Has this owner taken over their page, and is anyone seeing it?" One answer
// for Vinny over text. Owners an admin set up get a claim link; until they use
// it, Vinny resends it and answers questions. Once the page is theirs and
// nobody visits, Vinny walks them through the QR code, door hangers, the
// Facebook website field, and Avery's help for an existing website.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Views are counted over this many days when deciding if the page has traffic. */
export const LINK_TRAFFIC_WINDOW_DAYS = 14;
/** Fewer views than this in the window, with no booking or lead, is "no traffic". */
export const LINK_TRAFFIC_MIN_VIEWS = 5;
/** Bookings and leads in this window also count as traffic. */
export const LINK_RESULTS_WINDOW_DAYS = 30;
/** The due list only covers pages made this recently, so old accounts stay quiet. */
export const LINK_CHECK_DUE_LOOKBACK_DAYS = 60;
/** Avery Hollis's cell. Vinny texts it when an owner wants door hangers or website help. */
export const FOUNDER_PHONE_E164 = "+14041000002";

/** Village designs and orders the hangers; the owner says what it should say. */
export const DOOR_HANGER_OFFER = { quantity: 1000, priceCents: 3000 } as const;

/** Owners checked at once while building the due list. */
const DUE_BATCH = 10;

/**
 * - `claimed`: an admin set the account up and the owner has taken it over.
 * - `unclaimed`: an admin set it up and the owner has never signed in.
 * - `self_signup`: the owner made the account, so there was nothing to claim.
 */
export type LinkClaimState = "claimed" | "unclaimed" | "self_signup";

export type LinkCheckStage =
  /** Not claimed, and the page already gets visits. Send the claim link. */
  | "needs_claim"
  /** Not claimed and no visits. Claim link first, then the traffic coaching. */
  | "needs_claim_and_traffic"
  /** The owner has it, the page is off. Nothing to promote until it is on. */
  | "page_not_live"
  /** The owner has it, the page is live, nobody visits. Traffic coaching. */
  | "needs_traffic"
  /** Claimed and getting visits. Nothing to push. */
  | "on_track";

export type LinkTalkingPointKey =
  | "claim_link"
  | "claim_faq"
  | "turn_page_on"
  | "qr_code"
  | "door_hangers"
  | "facebook_website"
  | "existing_website"
  | "on_track";

export type LinkTalkingPoint = { key: LinkTalkingPointKey; text: string };

export type LinkFaq = { question: string; answer: string };

export type WebsiteHelpContact = {
  name: string;
  phoneE164: string | null;
  email: string | null;
};

export type LinkCheckSignals = {
  claim: LinkClaimState;
  pageLive: boolean;
  pageViews14d: number;
  newBookings30d: number;
  newLeads30d: number;
};

export type LinkCheck = {
  businessName: string;
  firstName: string;
  stage: LinkCheckStage;
  claim: {
    state: LinkClaimState;
    claimedAt: string | null;
    /** When the newest open claim link stops working, or null if none is open. */
    openLinkExpiresAt: string | null;
    /** When the newest open link was made, so nobody turns it off right after it went out. */
    openLinkSentAt: string | null;
    /** True when Vinny may send a fresh claim link (`send_claim_link`). */
    canSendLink: boolean;
  };
  traffic: {
    hasTraffic: boolean;
    pageViews14d: number;
    pageViews30d: number;
    newBookings30d: number;
    newLeads30d: number;
  };
  bookingPage: {
    live: boolean;
    url: string | null;
    qrImageUrl: string | null;
    qrSvgUrl: string | null;
  };
  websiteHelp: WebsiteHelpContact;
  doorHangerOffer: { quantity: number; priceCents: number };
  /** In the order Vinny should bring them up. Facts only; Vinny words the text. */
  talkingPoints: LinkTalkingPoint[];
  /** Answers for questions an owner asks before claiming. Empty once claimed. */
  claimFaq: LinkFaq[];
};

export function hasLinkTraffic(s: Omit<LinkCheckSignals, "claim" | "pageLive">): boolean {
  return s.pageViews14d >= LINK_TRAFFIC_MIN_VIEWS || s.newBookings30d > 0 || s.newLeads30d > 0;
}

export function linkCheckStage(s: LinkCheckSignals): LinkCheckStage {
  const traffic = hasLinkTraffic(s);
  if (s.claim === "unclaimed") {
    // With the page off there is no QR to hand out yet, so lead with the claim.
    return traffic || !s.pageLive ? "needs_claim" : "needs_claim_and_traffic";
  }
  if (!s.pageLive) return "page_not_live";
  return traffic ? "on_track" : "needs_traffic";
}

/** Who Vinny texts for door hangers and website help. Env overrides Avery's cell. */
export function websiteHelpContact(): WebsiteHelpContact {
  const clean = (v: string | undefined) => (v?.trim() ? v.trim() : null);
  return {
    name: clean(process.env.VILLAGE_WEBSITE_HELP_NAME) ?? "Avery",
    phoneE164: clean(process.env.VILLAGE_WEBSITE_HELP_PHONE) ?? FOUNDER_PHONE_E164,
    email: clean(process.env.VILLAGE_WEBSITE_HELP_EMAIL),
  };
}

const dollars = (cents: number) =>
  cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;

export function claimFaq(): LinkFaq[] {
  return [
    {
      question: "What is this link?",
      answer:
        "It opens your Village account. You pick a password and you're signed in. After that you log in with your phone number.",
    },
    {
      question: "Does it cost anything?",
      answer:
        "No. Claiming is free and the page stays on the Free plan unless you choose to upgrade.",
    },
    {
      question: "Is my page already live?",
      answer:
        "Yes, customers can already see it and book. Claiming lets you change it, see bookings, and get paid.",
    },
    {
      question: "The link doesn't work.",
      answer: `Each link lasts ${CLAIM_LINK_TTL_DAYS} days and works once. A new link turns off the old one. Ask and a fresh one gets sent.`,
    },
    {
      question: "Can I change what's on the page?",
      answer:
        "Yes. Once it's claimed you can edit services, prices, hours, and photos in the app, or just text the changes here.",
    },
  ];
}

export function linkTalkingPoints(input: {
  stage: LinkCheckStage;
  pageUrl: string | null;
  qrImageUrl: string | null;
  canSendLink: boolean;
  help: WebsiteHelpContact;
}): LinkTalkingPoint[] {
  const { stage, pageUrl, qrImageUrl, canSendLink, help } = input;
  const page = pageUrl ?? "your booking page";
  const points: LinkTalkingPoint[] = [];

  if (stage === "needs_claim" || stage === "needs_claim_and_traffic") {
    points.push({
      key: "claim_link",
      text: canSendLink
        ? `Your page is built at ${page}. The claim link makes it yours. Send a fresh one with send_claim_link and share it.`
        : `Your page is built at ${page}. A claim link can't be sent right now; ${help.name} can send one.`,
    });
    points.push({
      key: "claim_faq",
      text: "Answer their questions from claimFaq. Keep it short. If a claim link already went out in this chat, point them to it; a new link turns the old one off.",
    });
  }

  if (stage === "page_not_live") {
    points.push({
      key: "turn_page_on",
      text: "The booking page is turned off, so nobody can find it. Turn it on in the app before sharing anything.",
    });
  }

  if (stage === "needs_claim_and_traffic" || stage === "needs_traffic") {
    points.push({
      key: "qr_code",
      text: qrImageUrl
        ? `This is your QR code. It opens ${page}: ${qrImageUrl}`
        : `Your QR code opens ${page}. It's in the app under Share.`,
    });
    points.push({
      key: "door_hangers",
      text:
        `We recommend putting the QR code on door hangers in the streets where you already work. ` +
        `Offer: we design and order ${DOOR_HANGER_OFFER.quantity.toLocaleString("en-US")} door hangers for ` +
        `${dollars(DOOR_HANGER_OFFER.priceCents)}. Ask what they want it to say; once they say, send it to ` +
        `${help.name} and tell them we'll send over a few options. ${PRINT_FACTS.mailboxRule}`,
    });
    points.push({
      key: "facebook_website",
      text: `Put ${page} in the Website field of your Facebook business page, and post it there too, so people who find you on Facebook can book.`,
    });
    points.push({
      key: "existing_website",
      text: `Already have a website? ${help.name} will help set up Village on it. Ask for the site's address, send it to ${help.name}, and tell them ${help.name} will text them.`,
    });
  }

  if (stage === "on_track") {
    points.push({
      key: "on_track",
      text: "The page is claimed and people are visiting. No setup nudge needed.",
    });
  }

  return points;
}

type ClaimRow = { createdAt: Date; expiresAt: Date; claimedAt: Date | null };

/** Claim state from the account's claim links and its last sign-in. */
export function claimStateFrom(
  tokens: ClaimRow[],
  lastSignInAt: Date | null,
  now: Date,
): {
  state: LinkClaimState;
  claimedAt: Date | null;
  openLinkExpiresAt: Date | null;
  openLinkSentAt: Date | null;
} {
  if (tokens.length === 0) {
    return { state: "self_signup", claimedAt: null, openLinkExpiresAt: null, openLinkSentAt: null };
  }
  const used = tokens.find((t) => t.claimedAt);
  if (used?.claimedAt) {
    return {
      state: "claimed",
      claimedAt: used.claimedAt,
      openLinkExpiresAt: null,
      openLinkSentAt: null,
    };
  }
  // Signed in another way (phone code) without the link: the account is theirs.
  if (lastSignInAt) {
    return {
      state: "claimed",
      claimedAt: lastSignInAt,
      openLinkExpiresAt: null,
      openLinkSentAt: null,
    };
  }

  const open = tokens
    .filter((t) => !t.claimedAt && t.expiresAt > now)
    .sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())[0];
  return {
    state: "unclaimed",
    claimedAt: null,
    openLinkExpiresAt: open?.expiresAt ?? null,
    openLinkSentAt: open?.createdAt ?? null,
  };
}

async function lastSignInAt(userId: string): Promise<Date | null> {
  const rows = await prisma.$queryRaw<Array<{ last_sign_in_at: Date | null }>>`
    SELECT last_sign_in_at FROM auth.users WHERE id = ${userId}::uuid LIMIT 1
  `;
  return rows[0]?.last_sign_in_at ?? null;
}

export async function loadLinkCheck(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<LinkCheck | null> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      userId: true,
      businessName: true,
      slug: true,
      storefrontEnabled: true,
      isPubliclyVisible: true,
      user: {
        select: {
          firstName: true,
          isMinor: true,
          parentLinkAsMinor: { select: { status: true } },
        },
      },
    },
  });
  if (!profile) return null;

  const viewsStart = new Date(now.getTime() - LINK_TRAFFIC_WINDOW_DAYS * DAY_MS);
  const resultsStart = new Date(now.getTime() - LINK_RESULTS_WINDOW_DAYS * DAY_MS);

  const [tokens, signIn, pageViews14d, pageViews30d, newBookings30d, newLeads30d] =
    await Promise.all([
      prisma.ownerClaimToken.findMany({
        where: { providerProfileId },
        select: { createdAt: true, expiresAt: true, claimedAt: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      lastSignInAt(profile.userId),
      sumStorefrontPageViews({ providerProfileId, start: viewsStart, end: now }),
      sumStorefrontPageViews({ providerProfileId, start: resultsStart, end: now }),
      prisma.booking.count({
        where: {
          providerProfileId,
          createdAt: { gte: resultsStart },
          status: { in: [...GROWTH_JOB_STATUSES] },
        },
      }),
      prisma.lead.count({
        where: { sourceProviderId: providerProfileId, createdAt: { gte: resultsStart } },
      }),
    ]);

  const live = Boolean(
    profile.slug &&
    profile.storefrontEnabled &&
    isMinorStorefrontPublishable({
      isMinor: profile.user?.isMinor ?? false,
      isPubliclyVisible: profile.isPubliclyVisible ?? false,
      parentLinkStatus: profile.user?.parentLinkAsMinor?.status ?? null,
    }),
  );

  const claim = claimStateFrom(tokens, signIn, now);
  const signals: LinkCheckSignals = {
    claim: claim.state,
    pageLive: live,
    pageViews14d,
    newBookings30d,
    newLeads30d,
  };
  const stage = linkCheckStage(signals);
  const canSendLink = claim.state === "unclaimed";
  const pageUrl = profile.slug ? publicStorefrontUrl(profile.slug) : null;
  const qrImageUrl = live && profile.slug ? bookingPageQrImageUrl(profile.slug, "png") : null;
  const help = websiteHelpContact();

  return {
    businessName: profile.businessName?.trim() || "Your business",
    firstName: profile.user?.firstName ?? "",
    stage,
    claim: {
      state: claim.state,
      claimedAt: claim.claimedAt?.toISOString() ?? null,
      openLinkExpiresAt: claim.openLinkExpiresAt?.toISOString() ?? null,
      openLinkSentAt: claim.openLinkSentAt?.toISOString() ?? null,
      canSendLink,
    },
    traffic: {
      hasTraffic: hasLinkTraffic(signals),
      pageViews14d,
      pageViews30d,
      newBookings30d,
      newLeads30d,
    },
    bookingPage: {
      live,
      url: pageUrl,
      qrImageUrl,
      qrSvgUrl: live && profile.slug ? bookingPageQrImageUrl(profile.slug, "svg") : null,
    },
    websiteHelp: help,
    doorHangerOffer: { ...DOOR_HANGER_OFFER },
    talkingPoints: linkTalkingPoints({ stage, pageUrl, qrImageUrl, canSendLink, help }),
    claimFaq: claim.state === "unclaimed" ? claimFaq() : [],
  };
}

export type LinkCheckDue = {
  providerProfileId: string;
  stage: Exclude<LinkCheckStage, "on_track">;
  /** Whole days since the page was made, so comms can pace its follow-ups. */
  daysSinceSetup: number;
};

/**
 * Claimed or self-signup owners made in the last LINK_CHECK_DUE_LOOKBACK_DAYS
 * whose page still needs a nudge. Owners Village set up who have not claimed
 * are left out: Vinny never texts them first. The messaging side owns when and how
 * often it texts.
 */
export async function listLinkChecksDue(
  now: Date = new Date(),
  limit = 200,
): Promise<LinkCheckDue[]> {
  const since = new Date(now.getTime() - LINK_CHECK_DUE_LOOKBACK_DAYS * DAY_MS);
  const profiles = await prisma.providerProfile.findMany({
    where: { createdAt: { gte: since }, slug: { not: null } },
    select: { id: true, createdAt: true },
    // Newest first, so a busy month never pushes this week's setups off the list.
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  const due: LinkCheckDue[] = [];
  for (let i = 0; i < profiles.length; i += DUE_BATCH) {
    const batch = profiles.slice(i, i + DUE_BATCH);
    const checks = await Promise.all(batch.map((p) => loadLinkCheck(p.id, now)));
    batch.forEach((p, j) => {
      const check = checks[j];
      // Owners Village set up are never texted first before they claim.
      if (!check || check.stage === "on_track" || check.claim.state === "unclaimed") return;
      due.push({
        providerProfileId: p.id,
        stage: check.stage,
        daysSinceSetup: Math.floor((now.getTime() - p.createdAt.getTime()) / DAY_MS),
      });
    });
  }
  return due;
}
