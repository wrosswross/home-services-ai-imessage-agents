/**
 * Structured prefixes for provider write-tool results.
 *
 * Agents must treat `OK:` as success and `FAILED:` as failure. Clarification
 * / needs-more-info returns stay unprefixed (no write was attempted).
 */

const OK_PREFIX = /^OK:\s*/i;
const FAILED_PREFIX = /^FAILED:\s*/i;

/** Prefix a successful write-tool result with `OK: ` (idempotent). */
export function formatToolOk(message: string): string {
  const body = message.trimStart();
  if (OK_PREFIX.test(body)) return body;
  return `OK: ${body}`;
}

/** Prefix a failed write-tool result with `FAILED: ` (idempotent). */
export function formatToolFailed(message: string): string {
  const body = message.trimStart();
  if (FAILED_PREFIX.test(body)) return body;
  return `FAILED: ${body}`;
}
