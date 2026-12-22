import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertSafeQaDatabaseUrl } from "@/qa/database-url-safety";

export const QA_COMMS_INTERNAL_SECRET = "village-comms-qa-internal-secret-32b";

const LIVE_SERVICE_KEYS = [
  "BLOOIO_API_KEY",
  "BLOOIO_WEBHOOK_SECRET",
  "BLOOIO_API_URL",
  "BLOOIO_DEFAULT_NUMBER",
  "ANTHROPIC_API_KEY",
  "STRIPE_SECRET_KEY",
  "AGENTMAIL_API_KEY",
  "AGENTMAIL_WEBHOOK_SECRET",
  "GOOGLE_PLACES_API_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "DOTENV_CONFIG_PATH",
  "DOTENV_CONFIG_QUIET",
  "CONTACT_TOKEN_SECRET",
  "LEAD_WEBHOOK_SECRET",
] as const;

/** Parent-shell or `.env.local` key. Other live secrets stay unloaded. */
export const QA_AGENTMAIL_API_KEY_ENV = "QA_AGENTMAIL_API_KEY";

function defaultDotenvLocalPath(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", ".env.local");
}

/** Pull only QA_AGENTMAIL_API_KEY from dotenv text. Ignores every other secret. */
export function parseQaAgentMailKeyFromDotenv(text: string): string {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cut = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = cut.indexOf("=");
    if (eq <= 0) continue;
    if (cut.slice(0, eq) !== QA_AGENTMAIL_API_KEY_ENV) continue;
    let value = cut.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value.trim();
  }
  return "";
}

function readQaAgentMailKeyFromDotenvLocal(dotenvLocalPath: string): string {
  try {
    return parseQaAgentMailKeyFromDotenv(readFileSync(dotenvLocalPath, "utf8"));
  } catch {
    return "";
  }
}

export type QaAllowlistedEnv = {
  DATABASE_URL: string;
  DIRECT_URL: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY: string;
  INNGEST_EVENT_KEY: string;
  INNGEST_SIGNING_KEY: string;
  APP_URL: string;
  COMMS_API_URL: string;
  COMMS_INTERNAL_SECRET: string;
  EVAL_MODE: "1";
  NODE_ENV: "test";
};

/** Placeholder env that satisfies comms env.ts without live services. */
export function buildQaAllowlistedEnv(options: {
  databaseUrl: string;
  secret?: string;
}): QaAllowlistedEnv {
  assertSafeQaDatabaseUrl(options.databaseUrl);
  const secret = options.secret ?? QA_COMMS_INTERNAL_SECRET;
  if (secret.length < 32) {
    throw new Error("QA COMMS_INTERNAL_SECRET must be at least 32 characters.");
  }
  return {
    DATABASE_URL: options.databaseUrl,
    DIRECT_URL: options.databaseUrl,
    NEXT_PUBLIC_SUPABASE_URL: "https://qa.supabase.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "qa-anon-key-placeholder-20",
    INNGEST_EVENT_KEY: "qa-inngest-event-key",
    INNGEST_SIGNING_KEY: "qa-inngest-signing-key",
    APP_URL: "https://village-comms.qa.test",
    COMMS_API_URL: "https://village-comms.qa.test",
    COMMS_INTERNAL_SECRET: secret,
    EVAL_MODE: "1",
    NODE_ENV: "test",
  };
}

/**
 * Install allowlisted env on this process before any env.ts import.
 * Clears Blooio / Anthropic / Stripe / production AgentMail keys. The only
 * optional live secret is QA_AGENTMAIL_API_KEY from the parent shell or,
 * if missing there, a single line in `.env.local`.
 */
export function installQaAllowlistedEnv(options: {
  databaseUrl: string;
  secret?: string;
  /** `null` skips the file. Omit to read the messaging side `.env.local`. */
  dotenvLocalPath?: string | null;
}): QaAllowlistedEnv {
  const fromEnv = process.env[QA_AGENTMAIL_API_KEY_ENV]?.trim() ?? "";
  const dotenvPath =
    options.dotenvLocalPath === undefined
      ? defaultDotenvLocalPath()
      : options.dotenvLocalPath;
  const fromFile =
    fromEnv.length > 0 || dotenvPath === null
      ? ""
      : readQaAgentMailKeyFromDotenvLocal(dotenvPath);
  const qaAgentMailKey = fromEnv || fromFile;
  const installed = buildQaAllowlistedEnv(options);
  for (const key of LIVE_SERVICE_KEYS) {
    delete process.env[key];
  }
  delete process.env.QA_AGENTMAIL_LIVE;
  Object.assign(process.env, installed);
  if (qaAgentMailKey.length > 0) {
    process.env.AGENTMAIL_API_KEY = qaAgentMailKey;
    process.env.QA_AGENTMAIL_LIVE = "1";
  }
  return installed;
}

export function qaVillageChildEnv(installed: QaAllowlistedEnv): Record<string, string> {
  return {
    DATABASE_URL: installed.DATABASE_URL,
    DIRECT_URL: installed.DIRECT_URL,
    COMMS_INTERNAL_SECRET: installed.COMMS_INTERNAL_SECRET,
    COMMS_API_URL: installed.COMMS_API_URL,
    EVAL_MODE: installed.EVAL_MODE,
    NODE_ENV: installed.NODE_ENV,
  };
}
