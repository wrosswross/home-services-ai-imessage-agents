// Vinny's records calls go to a real records server on the seeded eval
// database. The harness starts a second `next dev` of this app under the shared
// fake clock, with only the env the routes need: no live keys, so it can't
// reach Stripe, email or production either.

import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { buildIsolatedSpawnEnv } from "@/qa/spawn-node";

export type VillageServer = { url: string; log: () => string; stop: () => void };

/** Paths that compile on first hit; warming them keeps a 10s client timeout from tripping mid-scenario. */
export function villageWarmupPaths(villageDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, `${rel}/${name}`);
      else if (name === "route.ts") out.push(rel.replace(/\[[^\]]+\]/g, "00000000-0000-4000-8000-000000000000"));
    }
  };
  walk(path.join(villageDir, "src/app/api/internal/comms"), "/api/internal/comms");
  out.push("/api/invoices/public/warmup", "/api/cron/job-starts-soon");
  return out;
}

/**
 * Every variable named in the checkout's .env files. `next dev` loads those
 * files but never overrides a variable that is already set, so each one is
 * passed as empty unless the harness sets it: a developer's real keys stay out.
 */
export function villageEnvFileKeys(villageDir: string): string[] {
  const keys = new Set<string>();
  for (const name of readdirSync(villageDir)) {
    if (!name.startsWith(".env")) continue;
    for (const line of readFileSync(path.join(villageDir, name), "utf8").split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (m) keys.add(m[1]!);
    }
  }
  return [...keys];
}

export async function startVillageServer(opts: {
  villageDir: string;
  port: number;
  databaseUrl: string;
  commsUrl: string;
  internalSecret: string;
  cronSecret: string;
  faketime: Record<string, string>;
  readyTimeoutMs?: number;
}): Promise<VillageServer> {
  const url = `http://127.0.0.1:${opts.port}`;
  // A server already on the port is a leftover from another run, with other
  // env and maybe another clock. Never reuse it.
  const taken = await fetch(url, { method: "HEAD" }).then(
    () => true,
    () => false,
  );
  if (taken) throw new Error(`port ${opts.port} is already in use; stop the old Village server first`);
  let output = "";
  const child: ChildProcess = spawn("npx", ["next", "dev", "-p", String(opts.port), "-H", "127.0.0.1"], {
    cwd: opts.villageDir,
    env: buildIsolatedSpawnEnv({
      ...Object.fromEntries(villageEnvFileKeys(opts.villageDir).map((k) => [k, ""])),
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_OPTIONS: `--max-old-space-size=6144 --require ${path.join(process.cwd(), "evals", "village-fetch-guard.cjs")}`,
      DATABASE_URL: opts.databaseUrl,
      DIRECT_URL: opts.databaseUrl,
      COMMS_API_URL: opts.commsUrl,
      COMMS_INTERNAL_SECRET: opts.internalSecret,
      CRON_SECRET: opts.cronSecret,
      NEXT_PUBLIC_APP_URL: url,
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "eval-anon-key",
      ...opts.faketime,
    }),
    stdio: ["ignore", "pipe", "pipe"],
    // Own process group, so stopping it also stops next-server under npx.
    detached: true,
  });
  child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr?.on("data", (d: Buffer) => (output += d.toString()));

  const stop = () => {
    if (child.pid === undefined || child.exitCode !== null) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  };
  const deadline = Date.now() + (opts.readyTimeoutMs ?? 180_000);
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Village server exited early:\n${output.slice(-3000)}`);
    try {
      await fetch(`${url}/api/internal/comms/customers/resolve`, { method: "POST" });
      break;
    } catch {
      if (Date.now() > deadline) {
        stop();
        throw new Error(`Village server not ready in time:\n${output.slice(-3000)}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  for (const p of villageWarmupPaths(opts.villageDir)) {
    await fetch(`${url}${p}`, { method: "GET" }).catch(() => undefined);
  }
  return { url, log: () => output, stop };
}
