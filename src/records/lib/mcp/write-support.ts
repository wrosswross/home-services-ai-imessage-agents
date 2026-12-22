import { completeKey, releaseKey, reserveKey } from "@/records/lib/idempotency/reserve-key";
import { getSiteUrl } from "@/records/lib/site-url";
import type { McpContext } from "@/records/lib/mcp/auth";
import { MCP_SCOPES } from "@/records/lib/mcp/env";
import { mcpError, mcpSuccess, type McpToolResult } from "@/records/lib/mcp/respond";
import type { RouteResult } from "@/records/lib/server/route-result";

type ToolResult = McpToolResult | ReturnType<typeof mcpError>;

/** Annotations for tools that create or edit drafts. Nothing is deleted or sent. */
export const DRAFT_WRITE_TOOL = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

/**
 * Where a tool points when something needs another plan: a public page that
 * only lists the plans. OpenAI's app rules (section 5.1) forbid tool results
 * that promote upgrades or link to a checkout or a page that starts one, and
 * allow a link to an informational plans page. Every AI client gets the same
 * page; changing plans happens in Village, not from the chat.
 */
export const PLANS_PATH = "/plans";

/** A tool the business's plan doesn't include: says so, with the plans page. */
export function planDoesNotInclude(what: "Quotes" | "Invoices") {
  return mcpError(`${what} aren't included in this business's Village plan.`, {
    plansUrl: absoluteUrl(PLANS_PATH),
  });
}

export function requireWriteScope(ctx: McpContext): ToolResult | null {
  if (ctx.scopes.includes(MCP_SCOPES.write)) return null;
  return mcpError(
    "This connection can read Village but not make changes. Disconnect and reconnect Village, and allow edits when asked.",
  );
}

/**
 * Provider-only label stored on rows an AI connector drafted. Customers never
 * see it; it tells the provider where a draft came from.
 */
export function draftedViaLabel(ctx: McpContext): string {
  const name = `${ctx.clientName ?? ""} ${ctx.clientId ?? ""}`.toLowerCase();
  if (name.includes("claude") || name.includes("anthropic")) return "Claude";
  if (name.includes("chatgpt") || name.includes("openai")) return "ChatGPT";
  if (name.includes("muse") || name.includes("meta")) return "Meta Muse";
  const raw = ctx.clientName?.trim();
  return raw ? raw.slice(0, 40) : "AI assistant";
}

export function absoluteUrl(path: string): string {
  return `${getSiteUrl().replace(/\/+$/, "")}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** Turn a shared write function's RouteResult into a tool error, or null on success. */
export function routeError(result: RouteResult): ToolResult | null {
  if (result.status >= 200 && result.status < 300) return null;
  const message =
    typeof result.body.error === "string" ? result.body.error : "Village could not save that.";
  return mcpError(message, { status: result.status });
}

/**
 * A replay must not read like a fresh action: a retried send would otherwise
 * report a second delivery that never happened.
 */
function markReplayed(result: ToolResult): ToolResult {
  const first = result.content[0];
  if (!first) return result;
  try {
    const payload = JSON.parse(first.text) as Record<string, unknown>;
    const original = typeof payload.summary === "string" ? payload.summary : "";
    return mcpSuccess({
      ...payload,
      summary:
        `Already done earlier; nothing new happened this time. The first result was: ${original}`.trim(),
      replayed: true,
      ...("sent" in payload ? { sent: false, alreadySent: payload.sent === true } : {}),
    });
  } catch {
    return result;
  }
}

/**
 * Replays the first result when an AI client retries a create with the same
 * requestId, so a retry never makes a second customer, quote or job. The key
 * is reserved before the work runs, so two concurrent calls (a double-tapped
 * confirm) can't both write; the second one is told it is already running.
 */
export async function withIdempotency(
  ctx: McpContext,
  toolName: string,
  requestId: string | undefined,
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  if (!requestId) return run();
  const ref = { providerProfileId: ctx.providerProfileId, toolName, key: requestId };

  const reservation = await reserveKey(ref);
  if (!reservation.reserved) {
    if (reservation.result === null) {
      return mcpError(
        "That request is already running. Wait a moment, then check before trying again.",
      );
    }
    return markReplayed(reservation.result as ToolResult);
  }

  let result: ToolResult;
  try {
    result = await run();
  } catch (err) {
    await releaseKey(ref);
    throw err;
  }
  if ("isError" in result && result.isError) {
    // Errors are not remembered, so the same request can be retried.
    await releaseKey(ref);
  } else {
    await completeKey(ref, result);
  }
  return result;
}

export { mcpSuccess };
