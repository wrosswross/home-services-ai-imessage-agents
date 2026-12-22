import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// This route must only be accessible outside of production.
export const runtime = "nodejs";

export async function GET() {
  if (process.env.NODE_ENV === "production") {
    return new Response("Not found", { status: 404 });
  }

  const htmlPath = join(process.cwd(), "src/app/dev/simulator/simulator.html");

  if (!existsSync(htmlPath)) {
    return new Response(
      `<!doctype html><html><body style="font-family: system-ui; padding: 40px; max-width: 600px; margin: 0 auto;">
      <h1>Simulator HTML not placed yet</h1>
      <p>Drop the approved HTML at <code>src/app/dev/simulator/simulator.html</code>, then refresh.</p>
      </body></html>`,
      { headers: { "Content-Type": "text/html" } },
    );
  }

  const html = readFileSync(htmlPath, "utf-8");
  return new Response(html, { headers: { "Content-Type": "text/html" } });
}
