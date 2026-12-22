// @vitest-environment node

import { Prisma } from "@/records/db/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  create: vi.fn(),
  track: vi.fn(),
  findUser: vi.fn(),
  sendMeta: vi.fn(),
  metaConfigured: vi.fn(() => true),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { signupAttribution: { create: m.create }, user: { findUnique: m.findUser } },
}));
vi.mock("@/records/lib/posthog/track", () => ({ trackServerEvent: m.track }));
vi.mock("@/records/lib/meta/conversions-api", () => ({
  isMetaCapiConfigured: m.metaConfigured,
  sendMetaServerEvent: m.sendMeta,
}));

import {
  readSignupAttribution,
  recordProviderSignup,
} from "@/records/lib/attribution/record-provider-signup";
import {
  SIGNUP_ATTRIBUTION_COOKIE,
  serializeSignupAttribution,
  signupAttributionFromRequest,
} from "@/records/lib/attribution/signup-attribution";

const attribution = signupAttributionFromRequest({
  searchParams: new URLSearchParams(
    "utm_source=meta&utm_content=pw_a_feed&trade=pressure-washing&ref=pw_a_feed",
  ),
  pathname: "/for/pressure-washing",
  referrer: null,
  selfHost: "www.village.example.com",
})!;

const metaCtx = {
  doNotSend: false,
  fbp: "fb.1.1.2",
  fbc: null,
  clientIp: "203.0.113.9",
  userAgent: "Safari",
  eventSourceUrl: "https://www.village.example.com/signup",
};

beforeEach(() => {
  m.create.mockReset();
  m.track.mockReset();
  m.sendMeta.mockReset();
  m.findUser.mockReset().mockResolvedValue({ email: "a@b.example.com", phone: "+14045550100" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("readSignupAttribution", () => {
  it("parses the cookie from a request-like cookie jar", () => {
    const value = serializeSignupAttribution(attribution)!;
    const jar = {
      get: (name: string) => (name === SIGNUP_ATTRIBUTION_COOKIE ? { value } : undefined),
    };
    expect(readSignupAttribution(jar)).toEqual(attribution);
    expect(readSignupAttribution(null)).toBeNull();
  });
});

describe("recordProviderSignup", () => {
  it("stores the source and sends signup_completed with $set_once person properties", async () => {
    m.create.mockResolvedValue({});
    await recordProviderSignup({ userId: "u1", channel: "web", attribution });
    expect(m.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "u1",
        channel: "web",
        trade: "pressure-washing",
        ref: "pw_a_feed",
        utmSource: "meta",
        utmContent: "pw_a_feed",
        landingPage: "/for/pressure-washing",
      }),
    });
    expect(m.track).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: "u1",
        event: "signup_completed",
        properties: expect.objectContaining({
          signup_channel: "web",
          trade: "pressure-washing",
          $set_once: expect.objectContaining({
            signup_channel: "web",
            signup_trade: "pressure-washing",
          }),
        }),
      }),
    );
  });

  it("does nothing on a retry (row already exists)", async () => {
    m.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    await recordProviderSignup({
      userId: "u1",
      channel: "text",
      attribution: null,
      adKeyword: "WASH",
    });
    expect(m.track).not.toHaveBeenCalled();
  });

  it("still sends the event when the row can't be written, and never throws", async () => {
    m.create.mockRejectedValue(new Error('relation "signup_attributions" does not exist'));
    await expect(
      recordProviderSignup({ userId: "u2", channel: "text", attribution: null, adKeyword: "JUNK" }),
    ).resolves.toBeUndefined();
    expect(m.track).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "signup_completed",
        properties: expect.objectContaining({ signup_channel: "text", ad_keyword: "JUNK" }),
      }),
    );
  });

  it("sends CompleteRegistration to Meta with the account's contact details", async () => {
    m.create.mockResolvedValue({});
    await recordProviderSignup({ userId: "u1", channel: "web", attribution, meta: metaCtx });
    expect(m.sendMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "CompleteRegistration",
        eventId: "signup_u1",
        context: metaCtx,
        user: { externalId: "u1", email: "a@b.example.com", phone: "+14045550100" },
        customData: expect.objectContaining({
          content_name: "pressure-washing",
          ad_ref: "pw_a_feed",
        }),
      }),
    );
  });

  it("skips Meta without request context, when told not to send, or on a retry", async () => {
    m.create.mockResolvedValue({});
    await recordProviderSignup({ userId: "u1", channel: "web", attribution });
    await recordProviderSignup({
      userId: "u1",
      channel: "web",
      attribution,
      meta: { ...metaCtx, doNotSend: true },
    });
    m.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    await recordProviderSignup({ userId: "u1", channel: "web", attribution, meta: metaCtx });
    expect(m.sendMeta).not.toHaveBeenCalled();
  });
});
