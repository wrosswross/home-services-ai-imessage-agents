import "server-only";

import { Prisma } from "@/records/db/client";

import { isMetaCapiConfigured, sendMetaServerEvent } from "@/records/lib/meta/conversions-api";
import type { MetaRequestContext } from "@/records/lib/meta/request-context";
import { prisma } from "@/records/lib/prisma";
import { trackServerEvent } from "@/records/lib/posthog/track";

import {
  SIGNUP_ATTRIBUTION_COOKIE,
  parseSignupAttributionCookie,
  signupPersonProperties,
  type SignupAttribution,
  type SignupChannel,
} from "./signup-attribution";

/** Minimal cookie reader so route handlers and plain Requests both work. */
export interface CookieSource {
  get(name: string): { value: string } | undefined;
}

export function readSignupAttribution(
  cookies: CookieSource | null | undefined,
): SignupAttribution | null {
  return parseSignupAttributionCookie(cookies?.get(SIGNUP_ATTRIBUTION_COOKIE)?.value);
}

/**
 * One call at every place a provider account is created (web signup, Google,
 * the text-first /join link, the Claude connect window).
 *
 * Stores the signup source on the account and sends `signup_completed` to
 * PostHog with the source as `$set_once` person properties. With `meta`, it
 * also sends CompleteRegistration to the Meta Conversions API so ad sets are
 * scored on real signups, text signups included. Idempotent: the
 * unique user_id means a retried request writes nothing and sends nothing.
 * Fire-and-forget like all analytics here. It never throws into signup.
 */
export async function recordProviderSignup(input: {
  userId: string;
  channel: SignupChannel;
  attribution: SignupAttribution | null;
  adKeyword?: string | null;
  /** Browser request details for the Conversions API; omit to skip Meta. */
  meta?: MetaRequestContext | null;
}): Promise<void> {
  const { userId, channel, attribution } = input;
  const adKeyword = input.adKeyword ?? null;

  try {
    await prisma.signupAttribution.create({
      data: {
        userId,
        channel,
        adKeyword,
        trade: attribution?.trade ?? null,
        ref: attribution?.ref ?? null,
        magnet: attribution?.magnet ?? null,
        utmSource: attribution?.utmSource ?? null,
        utmMedium: attribution?.utmMedium ?? null,
        utmCampaign: attribution?.utmCampaign ?? null,
        utmContent: attribution?.utmContent ?? null,
        utmTerm: attribution?.utmTerm ?? null,
        fbclid: attribution?.fbclid ?? null,
        gclid: attribution?.gclid ?? null,
        clickId: attribution?.clickId ?? null,
        referrerUrl: attribution?.referrerUrl ?? null,
        landingPage: attribution?.landingPage ?? null,
        firstSeenAt: attribution ? new Date(attribution.capturedAt) : null,
      },
    });
  } catch (err) {
    // Already recorded: this is a retry, so the event went out the first time.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    // Anything else (for example the table not migrated yet) must not cost us
    // the event, so log and carry on.
    console.error("[signup-attribution] could not store signup source", { userId, err });
  }

  await trackServerEvent({
    distinctId: userId,
    event: "signup_completed",
    properties: {
      signup_channel: channel,
      trade: attribution?.trade ?? null,
      ref: attribution?.ref ?? null,
      ad_keyword: adKeyword,
      utm_source: attribution?.utmSource ?? null,
      utm_campaign: attribution?.utmCampaign ?? null,
      utm_content: attribution?.utmContent ?? null,
      $set_once: signupPersonProperties(channel, attribution, adKeyword),
    },
  });

  if (input.meta && !input.meta.doNotSend && isMetaCapiConfigured()) {
    const contact = await prisma.user
      .findUnique({ where: { id: userId }, select: { email: true, phone: true } })
      .catch(() => null);
    await sendMetaServerEvent({
      eventName: "CompleteRegistration",
      eventId: `signup_${userId}`,
      context: input.meta,
      user: { externalId: userId, email: contact?.email, phone: contact?.phone },
      customData: {
        content_name: attribution?.trade ?? "general",
        signup_channel: channel,
        ad_ref: attribution?.ref ?? adKeyword,
      },
    });
  }
}
