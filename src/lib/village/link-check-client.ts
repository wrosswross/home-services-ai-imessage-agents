// Signed comms -> Village calls for the link check: has the owner claimed the
// page an admin built, and is it getting traffic. Village owns the claim links
// and page views (public.*), so comms only reads the answer and asks Village to
// mint a fresh claim link.

import {
  isVillageCallError,
  postToVillage,
  type VillageCallError,
} from "@/lib/village/booking-page-client";

const PATH = "/api/internal/comms/link-check";

export type LinkClaimState = "claimed" | "unclaimed" | "self_signup";

export type LinkCheckStage =
  | "needs_claim"
  | "needs_claim_and_traffic"
  | "page_not_live"
  | "needs_traffic"
  | "on_track";

export type LinkCheck = {
  businessName: string;
  firstName: string;
  stage: LinkCheckStage;
  claim: {
    state: LinkClaimState;
    claimedAt: string | null;
    openLinkExpiresAt: string | null;
    /** When the newest open link was made. */
    openLinkSentAt: string | null;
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
  websiteHelp: { name: string; phoneE164: string | null; email: string | null };
  doorHangerOffer: { quantity: number; priceCents: number };
  talkingPoints: Array<{ key: string; text: string }>;
  claimFaq: Array<{ question: string; answer: string }>;
};

export type ClaimLink = {
  claimUrl: string;
  pageUrl: string | null;
  expiresAt: string;
  /** The owner's number on file. The link goes to this number and no other. */
  phoneE164: string;
};

export type LinkCheckDue = {
  providerProfileId: string;
  stage: Exclude<LinkCheckStage, "on_track">;
  daysSinceSetup: number;
};

/** Claim state, traffic, and what to tell the owner. Reads only. */
export async function fetchLinkCheck(
  providerProfileId: string,
): Promise<LinkCheck | VillageCallError> {
  return postToVillage<LinkCheck>(PATH, { action: "status", providerProfileId });
}

/**
 * A fresh claim link for the owner at `expectedPhoneE164`. Village turns off
 * older links, and refuses before making one (422) when that is not the number
 * on the account. Also refused once the owner has signed in (409), for
 * self-signup accounts (404), and after three a day (429).
 */
export async function requestClaimLink(
  providerProfileId: string,
  expectedPhoneE164: string,
): Promise<ClaimLink | VillageCallError> {
  return postToVillage<ClaimLink>(PATH, {
    action: "send_claim_link",
    providerProfileId,
    expectedPhoneE164,
  });
}

/** Owners set up in the last 60 days who still need a claim or traffic nudge. */
export async function fetchLinkChecksDue(
  limit?: number,
): Promise<LinkCheckDue[] | VillageCallError> {
  const res = await postToVillage<{ due?: unknown }>(PATH, {
    action: "due",
    ...(limit ? { limit } : {}),
  });
  if (isVillageCallError(res)) return res;
  return Array.isArray(res.due) ? (res.due as LinkCheckDue[]) : [];
}
