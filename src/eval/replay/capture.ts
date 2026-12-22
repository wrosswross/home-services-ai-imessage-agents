// The transport is swapped for a capture sink. Every outbound HTTP
// call from this process goes through here: the model API and the local
// Village and comms servers pass, Blooio and AgentMail are recorded and
// answered with a fake success, and anything else is refused, so a replay
// can never text a real person or touch production.

export type CapturedCall = {
  /** Faked clock time of the call. */
  at: string;
  service: "blooio" | "agentmail";
  method: string;
  path: string;
  /** Blooio chat: a phone number or a group id. */
  chatId: string | null;
  /** Message text for a send. */
  text: string | null;
  /** True for a message send (not typing, read receipts or reactions). */
  isSend: boolean;
};

export type CaptureSink = {
  calls: CapturedCall[];
  sends: () => CapturedCall[];
  blocked: string[];
  uninstall: () => void;
};

const BLOOIO_HOSTS = new Set(["backend.blooio.com"]);
const AGENTMAIL_HOSTS = new Set(["api.agentmail.to"]);

const bodyText = async (body: unknown): Promise<string | null> => {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return null;
};

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

/**
 * Replaces globalThis.fetch. `allowHosts` are host:port strings that pass
 * through untouched (the model API, the local Village server, the comms shim).
 */
export function installCaptureSink(allowHosts: string[]): CaptureSink {
  const original = globalThis.fetch;
  const allowed = new Set(allowHosts.map((h) => h.toLowerCase()));
  const calls: CapturedCall[] = [];
  const blocked: string[] = [];
  let seq = 0;

  const patched: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();

    if (allowed.has(url.host.toLowerCase()) || allowed.has(url.hostname.toLowerCase())) {
      return original(input as RequestInfo, init);
    }

    if (BLOOIO_HOSTS.has(url.hostname)) {
      const raw = (await bodyText(init?.body)) ?? (request ? await request.clone().text() : null);
      let text: string | null = null;
      try {
        const parsed = raw ? (JSON.parse(raw) as { text?: unknown }) : null;
        text = typeof parsed?.text === "string" ? parsed.text : null;
      } catch {
        text = raw;
      }
      const chatMatch = /\/chats\/([^/]+)/.exec(url.pathname);
      const isSend = method === "POST" && /\/chats\/[^/]+\/messages$/.test(url.pathname);
      calls.push({
        at: new Date().toISOString(),
        service: "blooio",
        method,
        path: url.pathname,
        chatId: chatMatch ? decodeURIComponent(chatMatch[1]!) : null,
        text,
        isSend,
      });
      seq += 1;
      return isSend
        ? json(200, { message_id: `eval-blooio-${seq}`, status: "queued" })
        : json(200, { ok: true });
    }

    if (AGENTMAIL_HOSTS.has(url.hostname)) {
      const raw = (await bodyText(init?.body)) ?? null;
      seq += 1;
      calls.push({
        at: new Date().toISOString(),
        service: "agentmail",
        method,
        path: url.pathname,
        chatId: null,
        text: raw,
        isSend: method === "POST" && /\/messages(\/send)?$/.test(url.pathname),
      });
      return json(200, { message_id: `eval-agentmail-${seq}`, thread_id: `eval-thread-${seq}` });
    }

    blocked.push(`${method} ${url.host}${url.pathname}`);
    throw new TypeError(`fetch failed: ${url.host} is blocked in the eval harness`);
  };

  globalThis.fetch = patched;
  return {
    calls,
    sends: () => calls.filter((c) => c.isSend),
    blocked,
    uninstall: () => {
      globalThis.fetch = original;
    },
  };
}
