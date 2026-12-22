import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

import { redactDatabaseUrl } from "@/qa/database-url-safety";

const WINDOWS_INHERIT = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "APPDATA",
  "PROGRAMDATA",
] as const;

const UNIX_INHERIT = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "SHELL"] as const;

/**
 * Copy only the OS vars a Node child needs.
 * Do not inherit DATABASE_URL or dotenv files from the parent.
 */
export function buildIsolatedSpawnEnv(
  extra: Record<string, string>,
): NodeJS.ProcessEnv {
  const keys = process.platform === "win32" ? WINDOWS_INHERIT : UNIX_INHERIT;
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
  };

  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }

  if (process.platform === "win32") {
    const systemRoot = env.SYSTEMROOT ?? env.SystemRoot ?? process.env.SystemRoot;
    if (systemRoot) {
      env.SYSTEMROOT = systemRoot;
      env.SystemRoot = systemRoot;
    }
  }

  return { ...env, ...extra };
}

export function resolvePrismaCli(fromPackageRoot: string): string {
  const require = createRequire(path.join(fromPackageRoot, "package.json"));
  return require.resolve("prisma/build/index.js");
}

export function resolveTsxEsm(fromPackageRoot: string): string {
  const require = createRequire(path.join(fromPackageRoot, "package.json"));
  return require.resolve("tsx/esm");
}

export function resolveTsxCli(fromPackageRoot: string): string {
  const require = createRequire(path.join(fromPackageRoot, "package.json"));
  return require.resolve("tsx/cli");
}

export function redactProcessText(text: string, secrets: readonly string[]): string {
  let redacted = redactDatabaseUrl(text);
  for (const secret of secrets) {
    if (!secret) continue;
    redacted = redacted.split(secret).join("***");
  }
  return redacted;
}

export type RunNodeCliResult = {
  stdout: string;
  stderr: string;
};

/**
 * Run a JS CLI with `process.execPath` and `shell: false`.
 * On Windows this avoids `.cmd` shims that require a shell.
 */
export function runNodeCli(options: {
  scriptPath: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  secretsToRedact?: readonly string[];
  timeoutMs?: number;
}): Promise<RunNodeCliResult> {
  const secrets = options.secretsToRedact ?? [];
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [options.scriptPath, ...options.args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      child.kill();
      finish(
        new Error(
          `Timed out after ${timeoutMs}ms running ${path.basename(options.scriptPath)}.`,
        ),
      );
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      finish(error);
    });

    child.on("close", (code) => {
      if (code === 0) {
        finish(null, { stdout, stderr });
        return;
      }
      const detail = redactProcessText(
        [stderr, stdout].filter(Boolean).join("\n").trim() || `exit ${code ?? "unknown"}`,
        secrets,
      );
      finish(new Error(`Command failed (${path.basename(options.scriptPath)}): ${detail}`));
    });

    function finish(error: Error | null, result?: RunNodeCliResult) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result!);
    }
  });
}

function prismaChildEnv(databaseUrl: string): NodeJS.ProcessEnv {
  return buildIsolatedSpawnEnv({
    DATABASE_URL: databaseUrl,
    DIRECT_URL: databaseUrl,
    NODE_ENV: "test",
    CI: "1",
    PRISMA_HIDE_UPDATE_MESSAGE: "1",
  });
}

export async function runPrismaMigrateDeploy(options: {
  prismaCliPath: string;
  schemaPath: string;
  cwd: string;
  databaseUrl: string;
  secretsToRedact?: readonly string[];
}): Promise<void> {
  await runNodeCli({
    scriptPath: options.prismaCliPath,
    args: ["migrate", "deploy", "--schema", options.schemaPath],
    cwd: options.cwd,
    env: prismaChildEnv(options.databaseUrl),
    secretsToRedact: options.secretsToRedact,
    timeoutMs: 5 * 60_000,
  });
}

export async function runPrismaMigrateResolveApplied(options: {
  prismaCliPath: string;
  schemaPath: string;
  cwd: string;
  databaseUrl: string;
  migrationName: string;
  secretsToRedact?: readonly string[];
}): Promise<void> {
  await runNodeCli({
    scriptPath: options.prismaCliPath,
    args: [
      "migrate",
      "resolve",
      "--applied",
      options.migrationName,
      "--schema",
      options.schemaPath,
    ],
    cwd: options.cwd,
    env: prismaChildEnv(options.databaseUrl),
    secretsToRedact: options.secretsToRedact,
    timeoutMs: 60_000,
  });
}

/** Close schema drift after migrate deploy. Village history is missing some current columns. */
export async function runPrismaDbPush(options: {
  prismaCliPath: string;
  schemaPath: string;
  cwd: string;
  databaseUrl: string;
  secretsToRedact?: readonly string[];
}): Promise<void> {
  await runNodeCli({
    scriptPath: options.prismaCliPath,
    args: [
      "db",
      "push",
      "--schema",
      options.schemaPath,
      "--skip-generate",
      "--accept-data-loss",
    ],
    cwd: options.cwd,
    env: prismaChildEnv(options.databaseUrl),
    secretsToRedact: options.secretsToRedact,
    timeoutMs: 5 * 60_000,
  });
}
