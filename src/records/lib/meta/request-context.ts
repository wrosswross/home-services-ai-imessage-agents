import type { SignupAttribution } from "@/records/lib/attribution/signup-attribution";

/** Minimal cookie reader so NextRequest and test doubles both work. */
interface CookieReader {
  get(name: string): { value: string } | undefined;
}

/**
 * What the Conversions API needs from the browser request that finished a
 * signup. Meta matches the server event to the ad click through fbc/fbp, and
 * to the person through hashed contact details added later.
 */
export interface MetaRequestContext {
  /**
   * Send nothing to Meta: the visitor sent Global Privacy Control, or the
   * request came from the iOS app (ad tracking there would need Apple's App
   * Tracking Transparency prompt, which we don't show).
   */
  doNotSend: boolean;
  fbp: string | null;
  fbc: string | null;
  clientIp: string | null;
  userAgent: string | null;
  eventSourceUrl: string | null;
}

/** Same token src/middleware.ts uses to spot the iOS app's WebView. */
export const VILLAGE_APP_UA_TOKEN = "VillageApp";

const FBC_PATTERN = /^fb\.\d\.\d+\..+$/;
const FBP_PATTERN = /^fb\.\d\.\d+\.\d+$/;

/**
 * The Pixel writes `_fbc` when a visitor lands with `fbclid`. When the Pixel
 * never ran (blocked, or the visitor went straight from the ad to signup on
 * a text link), rebuild it from the fbclid our attribution cookie kept, in
 * Meta's documented `fb.1.<ms>.<fbclid>` form.
 */
export function deriveFbc(
  cookieFbc: string | null | undefined,
  attribution: Pick<SignupAttribution, "fbclid" | "capturedAt"> | null,
): string | null {
  if (cookieFbc && FBC_PATTERN.test(cookieFbc)) return cookieFbc;
  if (!attribution?.fbclid) return null;
  const ms = Date.parse(attribution.capturedAt);
  return `fb.1.${Number.isFinite(ms) ? ms : Date.now()}.${attribution.fbclid}`;
}

export function metaContextFromRequest(
  request: { headers?: Headers | null; cookies?: CookieReader | null },
  attribution: Pick<SignupAttribution, "fbclid" | "capturedAt"> | null,
): MetaRequestContext {
  // Defaults keep a malformed request from ever failing the signup it rides on.
  const headers = request.headers ?? new Headers();
  const cookies = request.cookies ?? { get: () => undefined };
  const fbp = cookies.get("_fbp")?.value ?? null;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return {
    doNotSend:
      headers.get("sec-gpc") === "1" ||
      (headers.get("user-agent") ?? "").includes(VILLAGE_APP_UA_TOKEN),
    fbp: fbp && FBP_PATTERN.test(fbp) ? fbp : null,
    fbc: deriveFbc(cookies.get("_fbc")?.value, attribution),
    clientIp: forwarded || headers.get("x-real-ip") || null,
    userAgent: headers.get("user-agent"),
    eventSourceUrl: headers.get("referer"),
  };
}
