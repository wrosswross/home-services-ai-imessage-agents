// Keeps live credentials out of a replay.

/**
 * Anything that looks like a credential or a service address. The cloud
 * environment may carry production keys (database, Supabase, Stripe, Blooio,
 * Twilio), so a replay strips every match before loading app code and sets
 * only the placeholders it needs. The model key is the one exception.
 */
const SECRET_LIKE =
  /(KEY|SECRET|TOKEN|PASSWORD|PASS|DATABASE_URL|DIRECT_URL|_URL$|SUPABASE|STRIPE|TWILIO|BLOOIO|AGENTMAIL|POSTHOG|REVENUECAT|ELEVENLABS|GOOGLE|VERCEL|INNGEST|UPSTASH|AWS_|SID$)/;
const KEEP = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"]);

/** Deletes every credential-like variable except the model key; returns their names. */
export function stripLiveEnv(env: NodeJS.ProcessEnv): string[] {
  const removed: string[] = [];
  for (const key of Object.keys(env)) {
    if (KEEP.has(key) || !SECRET_LIKE.test(key)) continue;
    // The harness's own settings are read before this runs.
    if (key.startsWith("EVAL_") || key.startsWith("FAKETIME")) continue;
    // Git's own config pairs (GIT_CONFIG_KEY_n with GIT_CONFIG_COUNT) aren't
    // credentials, and removing half of them breaks git.
    if (key.startsWith("GIT_CONFIG_")) continue;
    delete env[key];
    removed.push(key);
  }
  return removed;
}

