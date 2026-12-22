import type { DispatchStatus } from "@/records/db/client";

/** Dispatch rows that are no longer current assignees. */
export const CLOSED_DISPATCH_STATUSES = ["declined", "reassigned"] as const;

export type ClosedDispatchStatus = (typeof CLOSED_DISPATCH_STATUSES)[number];

/** Prisma `dispatchStatus` filter for current assignees only. */
export const ACTIVE_DISPATCH_STATUS_FILTER: { notIn: DispatchStatus[] } = {
  notIn: ["declined", "reassigned"],
};

/** Newest current assignment first. After replacement or re-add, this is the live payroll row. */
export const NEWEST_ACTIVE_DISPATCH_ORDER = { createdAt: "desc" } as const;

export function isClosedDispatchStatus(status: string): boolean {
  return (CLOSED_DISPATCH_STATUSES as readonly string[]).includes(status);
}

export function isActiveDispatchStatus(status: string): boolean {
  return !isClosedDispatchStatus(status);
}

/** Pick the newest live dispatch so sessions attach after mid-day replacement. */
export function selectNewestActiveDispatch<T extends { dispatchStatus: string; createdAt: Date }>(
  dispatches: T[],
): T | undefined {
  let newest: T | undefined;
  for (const dispatch of dispatches) {
    if (!isActiveDispatchStatus(dispatch.dispatchStatus)) continue;
    if (!newest || dispatch.createdAt.getTime() > newest.createdAt.getTime()) {
      newest = dispatch;
    }
  }
  return newest;
}
