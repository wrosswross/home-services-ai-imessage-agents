import { z } from "zod";

const schema = z.object({
  // Database
  DATABASE_URL: z.string().url(),
  DIRECT_URL: z.string().url(),

  // Supabase (the messaging side uses the anon key only)
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),

  // Inngest
  INNGEST_EVENT_KEY: z.string().min(1),
  INNGEST_SIGNING_KEY: z.string().min(1),
  INNGEST_DEV: z.string().optional(),

  // App
  APP_URL: z.string().url(),
  // Main Village provider app (village.example.com). Used for reverse S2S calls
  // such as agent receipt uploads into the private receipts bucket.
  VILLAGE_APP_URL: z.string().url().optional(),
  // Optional shorter public origin for /m/{code} map links in owner texts
  // (e.g. a custom domain aliased to this deployment). Falls back to APP_URL.
  SHORT_LINK_BASE_URL: z.string().url().optional(),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

  // Off unless set to "1": lets the local simulator post webhooks with the
  // header value "dev-bypass" in place of a real signature.
  ALLOW_DEV_WEBHOOK_BYPASS: z.string().optional(),

  // Optional
  BLOOIO_API_KEY: z.string().optional(),
  BLOOIO_API_URL: z.string().url().optional(),
  BLOOIO_WEBHOOK_SECRET: z.string().optional(),
  BLOOIO_DEFAULT_NUMBER: z.string().optional(),
  // Set to "1" in .env.local to route outbound SMS to the in-memory dev sink
  // instead of calling the real Blooio API. Required for Real mode in the
  // simulator so we don't send actual texts during development.
  BLOOIO_DEV_SINK: z.string().optional(),

  // Optional
  ANTHROPIC_API_KEY: z.string().min(10).optional(),
  // Google Places API: used by find_local_pros to search for real local contractors.
  GOOGLE_PLACES_API_KEY: z.string().optional(),
  // Autopay rollout. Set to "true" only where Village has
  // NEXT_PUBLIC_FLAG_AUTOPAY on, so Vinny never offers automatic card payments
  // Village can't take. Off (unset) in production until the pilot.
  AUTOPAY_ENABLED: z.enum(["true", "false"]).optional(),
  // Autopay pilot: comma-separated provider_profiles ids (the tenant
  // id) that have autopay while AUTOPAY_ENABLED stays off. Set to the same
  // list as Village's AUTOPAY_PROVIDER_PROFILE_IDS. Empty or unset: nobody.
  AUTOPAY_PROVIDER_PROFILE_IDS: z.string().optional(),
  // Meta lead ads: comma-separated provider_profiles ids (the tenant
  // id) that get Vinny's lead form tools. Set to the same list as Village's
  // META_LEAD_ADS_PROVIDER_PROFILE_IDS (Avery's account until App Review).
  // Empty or unset: nobody.
  META_LEAD_ADS_PROVIDER_PROFILE_IDS: z.string().optional(),
  // Test leads: comma-separated phone numbers that are always test
  // leads even though no Village account has them. Numbers on a Village
  // account are caught without this. Empty or unset: account numbers only.
  INTERNAL_TEST_PHONES: z.string().optional(),
  // Google Routes API: prospect route planning (stop order + drive times).
  GOOGLE_ROUTES_API_KEY: z.string().optional(),
  // Google Static Maps: route and customer map images sent to prospects.
  GOOGLE_MAPS_STATIC_API_KEY: z.string().optional(),
  // Coalesce burst window in ms (default 1500). Override in tests via env.
  COALESCE_WINDOW_MS: z.coerce.number().int().positive().optional().default(1500),

  // Optional
  UPSTASH_REDIS_REST_URL: z.string().url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),

  // Optional
  AGENTMAIL_API_KEY: z.string().optional(),
  AGENTMAIL_WEBHOOK_SECRET: z.string().optional(),
  // Resend: outbound email for providers without their own AgentMail inbox.
  // Replies come back to the shared replies@ AgentMail inbox.
  RESEND_API_KEY: z.string().optional(),
  // Internal webhook secret used by village app signup bridge.
  LEAD_WEBHOOK_SECRET: z.string().optional(),

  // Contact token HMAC signing (required when contact flow is active)
  CONTACT_TOKEN_SECRET: z.string().min(32).optional(),

  // Optional
  STRIPE_SECRET_KEY: z.string().optional(),

  // Inbox integration (records side): shared secret used to verify
  // server-to-server inbox API calls forwarded by the village app. The village
  // BFF signs each request with this secret; comms verifies the signature and
  // trusts the forwarded X-Village-Tenant-Id. Must match COMMS_INTERNAL_SECRET
  // on the village project. Min 32 chars so the HMAC has adequate entropy.
  COMMS_INTERNAL_SECRET: z.string().min(32).optional(),

  // Admin-only endpoints (e.g. POST /api/admin/owner-message). Signs the whole
  // request body; see src/lib/admin/admin-signature.ts. Kept separate from
  // COMMS_INTERNAL_SECRET so the Village app cannot call admin endpoints.
  // Unset = admin endpoints refuse every request.
  ADMIN_SIGNING_SECRET: z.string().min(32).optional(),
});

// An empty value in .env.local ("KEY=") means "not set". Without this, an
// optional URL or secret copied from .env.example as blank fails validation.
const definedEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== ""),
);

const result = schema.safeParse(definedEnv);
if (!result.success) {
  console.error("Invalid environment variables:");
  console.error(JSON.stringify(result.error.flatten().fieldErrors, null, 2));
  throw new Error("Environment validation failed. See .env.example.");
}

export const env = result.data;
