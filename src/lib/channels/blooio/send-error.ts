/**
 * Blooio v2 send errors. 403 / 429 / safety limits are not retryable.
 * 5xx is the only status we retry, and only with the same Idempotency-Key.
 */

export type BlooioParsedError = {
  status: number;
  code: string | null;
  message: string;
  retryable: boolean;
};

const SAFETY_CODES = new Set([
  "queue",
  "slow",
  "pause_new",
  "reply_only",
  "review",
  "dedicated_plan_required",
]);

function readCode(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const rec = payload as Record<string, unknown>;
  if (typeof rec.code === "string" && rec.code.trim()) return rec.code.trim();
  if (typeof rec.error === "string" && rec.error.trim()) return rec.error.trim();
  if (rec.error && typeof rec.error === "object") {
    const nested = rec.error as Record<string, unknown>;
    if (typeof nested.code === "string" && nested.code.trim()) {
      return nested.code.trim();
    }
  }
  return null;
}

function readMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  const rec = payload as Record<string, unknown>;
  if (typeof rec.message === "string" && rec.message.trim()) {
    return rec.message.trim();
  }
  if (typeof rec.error === "string" && rec.error.trim()) return rec.error.trim();
  if (rec.error && typeof rec.error === "object") {
    const nested = rec.error as Record<string, unknown>;
    if (typeof nested.message === "string" && nested.message.trim()) {
      return nested.message.trim();
    }
  }
  return fallback;
}

export function parseBlooioErrorBody(
  status: number,
  raw: string,
): BlooioParsedError {
  let payload: unknown = raw;
  try {
    payload = JSON.parse(raw) as unknown;
  } catch {
    payload = raw;
  }
  const code = readCode(payload);
  const retryable = status >= 500 && !SAFETY_CODES.has(code ?? "");
  return {
    status,
    code,
    message: readMessage(payload, raw || `HTTP ${status}`),
    retryable,
  };
}

export function shouldRetryBlooioSend(error: BlooioParsedError): boolean {
  return error.retryable;
}

export function formatBlooioError(error: BlooioParsedError): string {
  const code = error.code ? ` ${error.code}` : "";
  return `HTTP ${error.status}${code}: ${error.message}`;
}
