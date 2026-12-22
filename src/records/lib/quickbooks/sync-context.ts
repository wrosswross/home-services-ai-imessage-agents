import type { QboCustomer, QboItem } from "@/records/lib/quickbooks/entities";
import type { LastEvent } from "@/records/lib/quickbooks/sync-events";

/** What one sync run shares between the customer and item passes. */
export type SyncContext = {
  connectionId: string;
  realmId: string;
  incomeAccountId: string | null;
  now: () => Date;
  /** Waits between Intuit writes, so one run stays well under 10 a second and 500 a minute. */
  pace: () => Promise<void>;
  /** Writes left in this run; at zero the run stops and asks for another. */
  budget: { left: number; used: number };
  lastEvents: Map<string, LastEvent>;
  qboCustomers: () => Promise<QboCustomer[]>;
  qboItems: () => Promise<QboItem[]>;
};

/** True when there is budget for one more write (and takes it). */
export function takeWrite(ctx: SyncContext): boolean {
  if (ctx.budget.left <= 0) return false;
  ctx.budget.left -= 1;
  ctx.budget.used += 1;
  return true;
}

/** Runs `load` once and keeps the answer for the rest of the run. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load();
    return pending;
  };
}
