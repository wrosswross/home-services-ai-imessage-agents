// @vitest-environment node

import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildMetaEventPayload,
  normalizePhone,
  sendMetaServerEvent,
  type MetaServerEvent,
} from "@/records/lib/meta/conversions-api";
import { deriveFbc, metaContextFromRequest } from "@/records/lib/meta/request-context";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

function jar(values: Record<string, string>) {
  return { get: (name: string) => (name in values ? { value: values[name]! } : undefined) };
}

const browser = (extra: Record<string, string> = {}) =>
  new Headers({
    "user-agent": "Mozilla/5.0 Safari",
    "x-forwarded-for": "203.0.113.9, 10.0.0.1",
    referer: "https://www.village.example.com/signup",
    ...extra,
  });

const event = (overrides: Partial<MetaServerEvent> = {}): MetaServerEvent => ({
  eventName: "CompleteRegistration",
  eventId: "signup_u1",
  eventTime: new Date("2026-10-20T22:00:00Z"),
  context: metaContextFromRequest({ headers: browser(), cookies: jar({}) }, null),
  user: { externalId: "u1", email: " Avery@Example.com ", phone: "(404) 555-0100" },
  customData: { content_name: "pressure-washing", ad_ref: null },
  ...overrides,
});

describe("metaContextFromRequest", () => {
  it("reads the Pixel cookies, first forwarded IP, UA, and page", () => {
    const ctx = metaContextFromRequest(
      {
        headers: browser(),
        cookies: jar({ _fbp: "fb.1.1700000000000.123456", _fbc: "fb.1.1700000000000.AbC" }),
      },
      null,
    );
    expect(ctx).toEqual({
      doNotSend: false,
      fbp: "fb.1.1700000000000.123456",
      fbc: "fb.1.1700000000000.AbC",
      clientIp: "203.0.113.9",
      userAgent: "Mozilla/5.0 Safari",
      eventSourceUrl: "https://www.village.example.com/signup",
    });
  });

  it("sends nothing for Global Privacy Control or the iOS app", () => {
    const gpc = metaContextFromRequest(
      { headers: browser({ "sec-gpc": "1" }), cookies: jar({}) },
      null,
    );
    const app = metaContextFromRequest(
      { headers: browser({ "user-agent": "Mozilla/5.0 VillageApp/1.4" }), cookies: jar({}) },
      null,
    );
    expect(gpc.doNotSend).toBe(true);
    expect(app.doNotSend).toBe(true);
  });

  it("rebuilds fbc from the ad click when the Pixel never set it", () => {
    expect(deriveFbc(undefined, { fbclid: "IwAR1", capturedAt: "2026-10-20T21:00:00.000Z" })).toBe(
      `fb.1.${Date.parse("2026-10-20T21:00:00.000Z")}.IwAR1`,
    );
    expect(deriveFbc("garbage", null)).toBeNull();
  });
});

describe("buildMetaEventPayload", () => {
  it("hashes normalized contact details and the account id, and drops empty custom data", () => {
    const [row] = buildMetaEventPayload(event()).data;
    expect(row).toMatchObject({
      event_name: "CompleteRegistration",
      event_id: "signup_u1",
      event_time: Math.floor(Date.parse("2026-10-20T22:00:00Z") / 1000),
      action_source: "website",
      event_source_url: "https://www.village.example.com/signup",
      custom_data: { content_name: "pressure-washing" },
    });
    expect(row?.user_data).toEqual({
      external_id: [sha("u1")],
      em: [sha("avery@example.com")],
      ph: [sha("14045550100")],
      client_ip_address: "203.0.113.9",
      client_user_agent: "Mozilla/5.0 Safari",
    });
  });

  it("normalizes phones to digits with a country code", () => {
    expect(normalizePhone("+1 404-555-0100")).toBe("14045550100");
    expect(normalizePhone("4045550100")).toBe("14045550100");
    expect(normalizePhone("555")).toBeNull();
  });
});

describe("sendMetaServerEvent", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", "123");
    vi.stubEnv("META_CAPI_ACCESS_TOKEN", "tok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("posts to the pixel's events endpoint", async () => {
    await sendMetaServerEvent(event());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://graph.facebook.com/v27.0/123/events?access_token=tok");
    expect(JSON.parse(init.body).data[0].event_name).toBe("CompleteRegistration");
  });

  it("stays quiet when unconfigured or told not to send", async () => {
    vi.stubEnv("META_CAPI_ACCESS_TOKEN", "");
    await sendMetaServerEvent(event());
    vi.stubEnv("META_CAPI_ACCESS_TOKEN", "tok");
    await sendMetaServerEvent(event({ context: { ...event().context, doNotSend: true } }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws when Meta is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error("network"));
    await expect(sendMetaServerEvent(event())).resolves.toBeUndefined();
  });
});
