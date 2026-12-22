// Village calls back into comms (the job-starts-soon cron, gateway sends,
// inbox document sends) over signed HTTP. In a replay those calls land here:
// a plain Node server that hands each request to the real App Router handler
// in this process, so background work it queues goes through the inline
// Inngest runner and the capture sink like everything else.

import { readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import path from "node:path";

import { NextRequest } from "next/server";

type Route = { pattern: RegExp; params: string[]; file: string };

/** Every src/app/api/**\/route.ts as a matcher, static segments first. */
export function listApiRoutes(appDir: string): Route[] {
  const routes: Route[] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, [...segments, name]);
      else if (name === "route.ts") {
        const params: string[] = [];
        const source = segments
          .filter((s) => !(s.startsWith("(") && s.endsWith(")")))
          .map((s) => {
            const m = /^\[(\.\.\.)?(.+)\]$/.exec(s);
            if (!m) return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            params.push(m[2]!);
            return m[1] ? "(.+)" : "([^/]+)";
          })
          .join("/");
        routes.push({ pattern: new RegExp(`^/${source}/?$`), params, file: full });
      }
    }
  };
  walk(path.join(appDir, "api"), ["api"]);
  // Static routes before dynamic ones, like Next.
  return routes.sort((a, b) => a.params.length - b.params.length);
}

const readBody = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

export type CommsHttp = { url: string; requests: string[]; close: () => Promise<void> };

/**
 * Serves comms API routes on 127.0.0.1:`port`. `afterRequest` runs once the
 * handler returns (the runner drains queued background work there).
 */
export async function startCommsHttp(opts: {
  appDir: string;
  port: number;
  afterRequest?: () => Promise<void>;
}): Promise<CommsHttp> {
  const routes = listApiRoutes(opts.appDir);
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);
      const method = (req.method ?? "GET").toUpperCase();
      requests.push(`${method} ${url.pathname}`);
      const route = routes.find((r) => r.pattern.test(url.pathname));
      if (!route) {
        res.writeHead(404).end("no such comms route");
        return;
      }
      try {
        const mod = (await import(route.file)) as Record<string, unknown>;
        const handler = mod[method] as ((r: NextRequest, c: unknown) => Promise<Response>) | undefined;
        if (!handler) {
          res.writeHead(405).end();
          return;
        }
        const match = route.pattern.exec(url.pathname)!;
        const params = Object.fromEntries(route.params.map((p, i) => [p, decodeURIComponent(match[i + 1]!)]));
        const body = method === "GET" || method === "HEAD" ? undefined : new Uint8Array(await readBody(req));
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers.set(k, v);
          else if (Array.isArray(v)) headers.set(k, v.join(", "));
        }
        const response = await handler(new NextRequest(url, { method, headers, body }), {
          params: Promise.resolve(params),
        });
        const out = Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, Object.fromEntries(response.headers.entries())).end(out);
        await opts.afterRequest?.();
      } catch (err) {
        res.writeHead(500).end(err instanceof Error ? err.message : String(err));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(opts.port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${opts.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
