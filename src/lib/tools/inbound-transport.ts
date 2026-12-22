import { AsyncLocalStorage } from "node:async_hooks";

type TurnStore = { id: string; calls: Map<string, number> };

const inboundTransport = new AsyncLocalStorage<TurnStore>();

/** Bind the current inbound SMS/email transport id for crew execution tools. */
export function runWithInboundTransportId<T>(id: string, fn: () => T): T {
  return inboundTransport.run({ id, calls: new Map() }, fn);
}

export function inboundTransportId(): string | null {
  const id = inboundTransport.getStore()?.id;
  return id && id.trim() ? id : null;
}

/**
 * 0, 1, 2... for each call with this scope in the current turn. A retried
 * turn starts again at 0 (a fresh store), so its keys replay; a second call
 * in the same turn (set, Undo, set again) gets a new key.
 */
export function nextTurnCallIndex(scope: string): number {
  const store = inboundTransport.getStore();
  if (!store) return 0;
  const n = store.calls.get(scope) ?? 0;
  store.calls.set(scope, n + 1);
  return n;
}

export function executionIdempotencyKey(input: {
  inboundTransportMessageId: string;
  action: string;
  jobDayId?: string | null;
}): string {
  return `report-exec:${input.inboundTransportMessageId}:${input.action}:${input.jobDayId ?? "auto"}`;
}
