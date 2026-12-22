import "server-only";

import type { QboApiError } from "@/records/lib/quickbooks/api";
import { findQboItemsByName } from "@/records/lib/quickbooks/deposit-transactions";
import { saveQboItem } from "@/records/lib/quickbooks/entities";
import { normalizeName } from "@/records/lib/quickbooks/match";
import { isPermanent } from "@/records/lib/quickbooks/push-records";
import { takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";

export type ReactivatedItem =
  | { state: "ok"; id: string }
  | { state: "more" }
  | { state: "failed"; err: QboApiError };

const isSaleItem = (type: string | null) => type !== "Category" && type !== "Group";

/**
 * One of Village's own items (Tip, Discounts, Other services, Refunds) that
 * the run's item list didn't show. That list holds active items only, so a
 * turned-off item of the same name is only seen with one read here, and
 * making a second one would fail on the taken name (or, for Other services,
 * make "Other services (2)"). A turned-off one is turned back on (Active is
 * all that changes); an active one the list missed is used as it is.
 *
 * Null when QuickBooks has no item of that name at all: the caller makes it.
 * The name is Village's own, never owner text.
 */
export async function findOrReactivateItem(
  ctx: SyncContext,
  name: string,
): Promise<ReactivatedItem | null> {
  const named = (await findQboItemsByName(ctx.connectionId, name)).filter(
    (row) => normalizeName(row.name) === normalizeName(name) && isSaleItem(row.type),
  );
  if (named.length === 0) return null;
  const active = named.find((row) => row.active);
  if (active) return { state: "ok", id: active.id };
  const off = named[0]!;
  if (!takeWrite(ctx)) return { state: "more" };
  await ctx.pace();
  try {
    // A sparse update, so no requestid to rotate: a refusal is just reported.
    const on = await saveQboItem(ctx.connectionId, {
      Id: off.id,
      SyncToken: off.syncToken,
      sparse: true,
      Active: true,
    });
    return { state: "ok", id: on.id };
  } catch (err) {
    if (!isPermanent(err)) throw err;
    return { state: "failed", err };
  }
}
