import { prisma } from "@/records/lib/prisma";
import { ApnsClient, Errors, Notification, type ApnsError } from "apns2";

// APNs (Apple Push Notification service) delivery layer.
//
// This module is the *second* delivery channel for notifications. The DB
// `Notification` row remains the source of truth (the in-app bell reads it);
// push is a best-effort alert that mirrors that row to the user's iOS devices.
//
// All Apple credentials come from env so nothing secret lives in code:
//   APPLE_TEAM_ID     – 10-char Apple developer team id
//   APNS_KEY_ID       – 10-char key id for the .p8 auth key
//   APNS_SIGNING_KEY  – contents of the AuthKey_XXXX.p8 file
//   APNS_BUNDLE_ID    – the app bundle id, e.g. com.example.village (defaultTopic)
//   APNS_PRODUCTION   – "true" to target Apple's production host (TestFlight +
//                       App Store builds use production; local debug uses sandbox)

interface SendPushParams {
  userId: string;
  title: string;
  body: string;
  /** Arbitrary metadata for deep-linking (e.g. { booking_id }). Coerced to strings. */
  data?: unknown;
}

/**
 * True only when every Apple credential is present. Lets callers (and the app
 * as a whole) run normally with push simply disabled when unconfigured; e.g.
 * in local dev or before the Apple Developer account is set up.
 */
export function isPushConfigured(): boolean {
  return Boolean(
    process.env.APPLE_TEAM_ID &&
    process.env.APNS_KEY_ID &&
    process.env.APNS_SIGNING_KEY &&
    process.env.APNS_BUNDLE_ID,
  );
}

// Lazily-built singleton. We avoid constructing the client at import time so
// that importing this module never throws when credentials are absent.
let cachedClient: ApnsClient | null = null;

function getClient(): ApnsClient {
  if (cachedClient) return cachedClient;

  // Env values often store the .p8 newlines escaped as "\n"; restore them.
  const signingKey = (process.env.APNS_SIGNING_KEY ?? "").replace(/\\n/g, "\n");

  cachedClient = new ApnsClient({
    team: process.env.APPLE_TEAM_ID ?? "",
    keyId: process.env.APNS_KEY_ID ?? "",
    signingKey,
    defaultTopic: process.env.APNS_BUNDLE_ID ?? "",
    host:
      process.env.APNS_PRODUCTION === "true" ? "api.push.apple.com" : "api.sandbox.push.apple.com",
  });

  return cachedClient;
}

/**
 * APNs custom payload values are flat metadata. We coerce any JSON-ish input
 * into a flat `Record<string, string>` so the client tap handler can rely on
 * string values (e.g. `data.booking_id`). Nested objects are JSON-stringified.
 */
export function normalizeData(data: unknown): Record<string, string> {
  if (data === null || typeof data !== "object") return {};

  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (value === null || value === undefined) continue;
    out[key] = typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  return out;
}

/**
 * Send a push to every registered device for a user. Best-effort: never throws
 * to the caller. Invalid tokens (uninstalled apps) are pruned automatically so
 * we stop wasting requests on dead devices.
 */
export async function sendPushToUser(params: SendPushParams): Promise<void> {
  if (!isPushConfigured()) return;

  const devices = await prisma.pushDevice.findMany({
    where: { userId: params.userId },
  });
  if (devices.length === 0) return;

  const data = normalizeData(params.data);
  const notifications = devices.map(
    (d) =>
      new Notification(d.token, {
        alert: { title: params.title, body: params.body },
        sound: "default",
        badge: 1,
        data,
      }),
  );

  const client = getClient();
  const results = await client.sendMany(notifications);

  // Collect tokens Apple says are permanently invalid and delete them.
  const deadTokens: string[] = [];
  for (const result of results) {
    if (!isErrorResult(result)) continue;
    const reason = result.error.reason;
    if (reason === Errors.badDeviceToken || reason === Errors.unregistered) {
      deadTokens.push(result.error.notification.deviceToken);
    }
  }

  if (deadTokens.length > 0) {
    await prisma.pushDevice.deleteMany({
      where: { token: { in: deadTokens } },
    });
  }
}

function isErrorResult(
  result: Notification | { error: ApnsError },
): result is { error: ApnsError } {
  return "error" in result;
}
