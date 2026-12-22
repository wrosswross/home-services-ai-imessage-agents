import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  buildQaAllowlistedEnv,
  installQaAllowlistedEnv,
  parseQaAgentMailKeyFromDotenv,
  QA_COMMS_INTERNAL_SECRET,
  qaVillageChildEnv,
} from "@/qa/allowlisted-env";

const QA_URL = "postgresql://qa:test@127.0.0.1:55432/postgres";

describe("allowlisted QA env", () => {
  const original = { ...process.env };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in original)) delete process.env[key];
    }
    Object.assign(process.env, original);
  });

  it("builds placeholders without reading dotenv files", () => {
    const env = buildQaAllowlistedEnv({ databaseUrl: QA_URL });
    expect(env.EVAL_MODE).toBe("1");
    expect(env.COMMS_INTERNAL_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(env.COMMS_INTERNAL_SECRET).toBe(QA_COMMS_INTERNAL_SECRET);
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toContain(".invalid");
    expect(env.DATABASE_URL).toContain("127.0.0.1");
  });

  it("refuses a live database URL", () => {
    expect(() =>
      buildQaAllowlistedEnv({
        databaseUrl: "postgresql://postgres:secret@db.abcdefghij.supabase.co:5432/postgres",
      }),
    ).toThrow();
  });

  it("installs allowlisted keys and clears live service credentials", () => {
    process.env.BLOOIO_API_KEY = "live-blooio";
    process.env.ANTHROPIC_API_KEY = "live-anthropic";
    process.env.DOTENV_CONFIG_PATH = "C:\\secrets\\.env.local";
    process.env.DATABASE_URL = "postgresql://live.example.invalid/postgres";

    const installed = installQaAllowlistedEnv({
      databaseUrl: QA_URL,
      dotenvLocalPath: null,
    });

    expect(process.env.DATABASE_URL).toBe(QA_URL);
    expect(process.env.EVAL_MODE).toBe("1");
    expect(process.env.COMMS_INTERNAL_SECRET).toBe(QA_COMMS_INTERNAL_SECRET);
    expect(process.env.BLOOIO_API_KEY).toBeUndefined();
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(process.env.AGENTMAIL_API_KEY).toBeUndefined();
    expect(process.env.QA_AGENTMAIL_LIVE).toBeUndefined();
    expect(process.env.DOTENV_CONFIG_PATH).toBeUndefined();
    expect(qaVillageChildEnv(installed)).not.toHaveProperty("BLOOIO_API_KEY");
    expect(qaVillageChildEnv(installed).COMMS_INTERNAL_SECRET).toBe(
      QA_COMMS_INTERNAL_SECRET,
    );
  });

  it("keeps a parent-shell QA AgentMail key and marks live send", () => {
    process.env.QA_AGENTMAIL_API_KEY = "qa-only-agentmail-key";
    process.env.AGENTMAIL_API_KEY = "production-agentmail-key";

    installQaAllowlistedEnv({ databaseUrl: QA_URL, dotenvLocalPath: null });

    expect(process.env.AGENTMAIL_API_KEY).toBe("qa-only-agentmail-key");
    expect(process.env.QA_AGENTMAIL_LIVE).toBe("1");
  });

  it("parses only QA_AGENTMAIL_API_KEY from dotenv text", () => {
    expect(
      parseQaAgentMailKeyFromDotenv(
        [
          "BLOOIO_API_KEY=should-not-load",
          "QA_AGENTMAIL_API_KEY=\"qa-from-file\"",
          "ANTHROPIC_API_KEY=also-not-load",
        ].join("\n"),
      ),
    ).toBe("qa-from-file");
    expect(parseQaAgentMailKeyFromDotenv("AGENTMAIL_API_KEY=production-key")).toBe(
      "",
    );
  });

  it("installs QA AgentMail from a dotenv file when the parent shell has no key", () => {
    delete process.env.QA_AGENTMAIL_API_KEY;
    process.env.AGENTMAIL_API_KEY = "production-agentmail-key";
    const dir = mkdtempSync(path.join(tmpdir(), "qa-dotenv-"));
    const dotenvPath = path.join(dir, ".env.local");
    writeFileSync(
      dotenvPath,
      [
        "BLOOIO_API_KEY=should-not-load",
        "QA_AGENTMAIL_API_KEY=qa-from-file-install",
        "ANTHROPIC_API_KEY=also-not-load",
      ].join("\n"),
    );

    installQaAllowlistedEnv({
      databaseUrl: QA_URL,
      dotenvLocalPath: dotenvPath,
    });

    expect(process.env.AGENTMAIL_API_KEY).toBe("qa-from-file-install");
    expect(process.env.QA_AGENTMAIL_LIVE).toBe("1");
    expect(process.env.BLOOIO_API_KEY).toBeUndefined();
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
  });
});
