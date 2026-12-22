import { describe, expect, it } from "vitest";

import { buildIsolatedSpawnEnv, resolveTsxCli, resolveTsxEsm } from "@/qa/spawn-node";

describe("buildIsolatedSpawnEnv", () => {
  it("uses only OS variables plus explicit database configuration", () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://live.example.invalid/postgres";

    try {
      const isolated = buildIsolatedSpawnEnv({ NODE_ENV: "test" });
      const configured = buildIsolatedSpawnEnv({
        DATABASE_URL: "postgresql://qa:test@127.0.0.1:55432/postgres",
      });

      expect(isolated).not.toHaveProperty("DATABASE_URL");
      expect(isolated).not.toHaveProperty("DOTENV_CONFIG_PATH");
      expect(configured.DATABASE_URL).toContain("@127.0.0.1:");
      expect(configured.NODE_ENV).toBe("test");
    } finally {
      if (originalDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
    }
  });
});

describe("resolveTsx helpers", () => {
  it("resolves the tsx ESM loader and CLI from this package", () => {
    expect(resolveTsxEsm(process.cwd())).toMatch(/tsx[/\\].*esm/i);
    expect(resolveTsxCli(process.cwd())).toMatch(/tsx[/\\].*cli/i);
  });
});
