import "server-only";

import { prisma } from "@/records/lib/prisma";
import { saveQboItem, type QboItem } from "@/records/lib/quickbooks/entities";
import {
  itemNameCandidates,
  matchItem,
  normalizeName,
  type VillageItem,
} from "@/records/lib/quickbooks/match";
import {
  itemCreateBody,
  itemRenameBody,
  nameHash,
  OTHER_SERVICES_ITEM_NAME,
} from "@/records/lib/quickbooks/payloads";
import { createWithNames, updateWithRetry } from "@/records/lib/quickbooks/push-records";
import { findOrReactivateItem } from "@/records/lib/quickbooks/reactivate-item";
import { loadRequestIds } from "@/records/lib/quickbooks/request-ids";
import { takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import { recordSyncEvent, recordSyncEventOnce } from "@/records/lib/quickbooks/sync-events";
import { linkKey, type ScopeLink } from "@/records/lib/quickbooks/sync-scope";

/**
 * The item pass: each service, package and add-on matches a QuickBooks item
 * by name or gets a Service item to the income account picked at connect.
 * Two Village records with one name share one item. Items Village made follow
 * a rename in Village; items the owner already had are never changed.
 * Also makes sure the "Other services" item exists for custom lines.
 */

type Done = "done" | "more";

async function link(
  ctx: SyncContext,
  item: VillageItem,
  qbo: { id: string; name: string; syncToken: string },
  method: "name" | "created",
): Promise<void> {
  const created = await prisma.quickBooksLink.create({
    data: {
      connectionId: ctx.connectionId,
      realmId: ctx.realmId,
      villageKind: item.kind,
      villageId: item.id,
      qboType: "Item",
      qboId: qbo.id,
      qboName: qbo.name.slice(0, 500),
      syncToken: qbo.syncToken.slice(0, 32),
      matchMethod: method,
      lastPushedHash: nameHash(item.name),
      lastPushedAt: method === "created" ? ctx.now() : null,
    },
    select: { id: true },
  });
  await recordSyncEvent({
    connectionId: ctx.connectionId,
    linkId: created.id,
    villageKind: item.kind,
    villageId: item.id,
    action: method === "created" ? "create" : "match",
    status: "sent",
  });
}

/** A rejected create counts, so the next try gets new requestids (request-ids.ts). */
async function createItem(ctx: SyncContext, name: string, requestKey: string, item?: VillageItem) {
  const ids = await loadRequestIds(ctx.connectionId, [
    ctx.connectionId,
    ctx.realmId,
    "item",
    requestKey,
  ]);
  await ctx.pace();
  const outcome = await createWithNames(itemNameCandidates(name), (candidate) =>
    saveQboItem(
      ctx.connectionId,
      itemCreateBody(candidate, ctx.incomeAccountId!, item),
      ids.id([candidate]),
    ),
  );
  if (!outcome.ok) await ids.rejected();
  return outcome;
}

/** The shared "Other services" item: matched by name, else made once. */
async function ensureOtherServicesItem(
  ctx: SyncContext,
  otherServicesItemId: string | null,
): Promise<Done> {
  if (otherServicesItemId) return "done";
  const found = matchItem(OTHER_SERVICES_ITEM_NAME, await ctx.qboItems());
  let id = found?.id ?? null;
  if (!id) {
    // Turned off in QuickBooks: on again, not a second "Other services (2)".
    // If QuickBooks won't turn it back on, a new one is made below (the taken
    // name moves it to "Other services (2)"): without the item, every invoice
    // with a custom line or fee would wait with no Needs You item.
    const reactivated = await findOrReactivateItem(ctx, OTHER_SERVICES_ITEM_NAME);
    if (reactivated?.state === "more") return "more";
    if (reactivated?.state === "failed") {
      console.error("[quickbooks] Other services item could not be turned back on", {
        connectionId: ctx.connectionId,
        code: reactivated.err.code,
        intuitTid: reactivated.err.intuitTid,
      });
    } else if (reactivated) {
      id = reactivated.id;
    }
  }
  if (!id) {
    if (!takeWrite(ctx)) return "more";
    const outcome = await createItem(ctx, OTHER_SERVICES_ITEM_NAME, "other_services");
    if (!outcome.ok) {
      console.error("[quickbooks] Other services item failed", {
        connectionId: ctx.connectionId,
        code: outcome.code,
        intuitTid: outcome.intuitTid,
      });
      return "done";
    }
    id = outcome.saved.id;
  }
  await prisma.quickBooksConnection.update({
    where: { id: ctx.connectionId },
    data: { otherServicesItemId: id },
  });
  return "done";
}

export async function syncItems(
  ctx: SyncContext,
  items: readonly VillageItem[],
  links: Map<string, ScopeLink>,
  otherServicesItemId: string | null,
): Promise<Done> {
  // Items need the income account picked at connect; Start sending sets it.
  if (!ctx.incomeAccountId) return "done";
  const unlinked = items.filter((item) => !links.get(linkKey(item.kind, item.id)));

  if (unlinked.length > 0) {
    const qboItems: QboItem[] = await ctx.qboItems();
    // Items made earlier in this run, by normalized Village name.
    const madeNow = new Map<string, { id: string; name: string; syncToken: string }>();
    for (const item of unlinked) {
      const key = normalizeName(item.name);
      const existing = matchItem(item.name, qboItems) ?? madeNow.get(key);
      if (existing) {
        await link(ctx, item, existing, "name");
        continue;
      }
      if (!takeWrite(ctx)) return "more";
      const outcome = await createItem(ctx, item.name, `${item.kind}:${item.id}`, item);
      if (!outcome.ok) {
        await recordSyncEventOnce(
          {
            connectionId: ctx.connectionId,
            villageKind: item.kind,
            villageId: item.id,
            action: "create",
            status: "failed",
            errorCode: outcome.code ?? String(outcome.status),
            intuitTid: outcome.intuitTid,
            message: outcome.message,
          },
          ctx.lastEvents,
        );
        continue;
      }
      madeNow.set(key, outcome.saved);
      await link(ctx, item, outcome.saved, "created");
    }
  }

  for (const item of items) {
    const existing = links.get(linkKey(item.kind, item.id));
    if (!existing?.qboId || existing.matchMethod !== "created") continue;
    const hash = nameHash(item.name);
    if (existing.lastPushedHash === hash) continue;
    if (!takeWrite(ctx)) return "more";
    await ctx.pace();
    const outcome = await updateWithRetry({
      connectionId: ctx.connectionId,
      entity: "item",
      qboId: existing.qboId,
      syncToken: existing.syncToken ?? "0",
      names: itemNameCandidates(item.name),
      write: (syncToken, name) =>
        saveQboItem(
          ctx.connectionId,
          itemRenameBody({ qboId: existing.qboId!, syncToken }, name ?? item.name),
        ),
    });
    await prisma.quickBooksLink.update({
      where: { id: existing.id },
      data: outcome.ok
        ? {
            qboName: outcome.saved.name.slice(0, 500),
            syncToken: outcome.saved.syncToken.slice(0, 32),
            lastPushedHash: hash,
            lastPushedAt: ctx.now(),
          }
        : { lastPushedHash: hash },
    });
    await recordSyncEventOnce(
      {
        connectionId: ctx.connectionId,
        linkId: existing.id,
        villageKind: item.kind,
        villageId: item.id,
        action: "update",
        status: outcome.ok ? "sent" : "failed",
        errorCode: outcome.ok ? null : (outcome.code ?? String(outcome.status)),
        intuitTid: outcome.ok ? null : outcome.intuitTid,
        message: outcome.ok ? null : outcome.message,
      },
      outcome.ok ? new Map() : ctx.lastEvents,
    );
  }

  return ensureOtherServicesItem(ctx, otherServicesItemId);
}
