import "server-only";

import { prisma } from "@/records/lib/prisma";
import { saveQboCustomer, type SavedEntity } from "@/records/lib/quickbooks/entities";
import {
  customerNameCandidates,
  linkedCustomerQboIds,
  matchCustomers,
  type VillageCustomer,
} from "@/records/lib/quickbooks/match";
import {
  customerCreateBody,
  customerHash,
  customerUpdateBody,
  hashFieldsPart,
  hashNamePart,
} from "@/records/lib/quickbooks/payloads";
import { createWithNames, updateWithRetry, type WriteOutcome } from "@/records/lib/quickbooks/push-records";
import { loadRequestIds } from "@/records/lib/quickbooks/request-ids";
import { takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import { recordSyncEvent, recordSyncEventOnce } from "@/records/lib/quickbooks/sync-events";
import { linkKey, type ScopeLink } from "@/records/lib/quickbooks/sync-scope";

/**
 * The customer pass: match the ones not linked yet, make the new ones, and
 * send edits for linked ones (only when a Village field changed). Two
 * possible matches wait for the owner (a needs_owner event, written once).
 */

export const TWO_MATCHES = "two_matches";

type Done = "done" | "more";

async function saveLink(
  ctx: SyncContext,
  customer: VillageCustomer,
  existing: ScopeLink | undefined,
  data: {
    qboId: string;
    qboName: string;
    syncToken: string;
    matchMethod: ScopeLink["matchMethod"];
    pushed: boolean;
  },
): Promise<string> {
  const now = ctx.now();
  const fields = {
    qboType: "Customer",
    qboId: data.qboId,
    qboName: data.qboName.slice(0, 500),
    syncToken: data.syncToken.slice(0, 32),
    matchMethod: data.matchMethod,
    lastPushedHash: customerHash(customer),
    lastPushedAt: data.pushed ? now : null,
  };
  if (existing) {
    await prisma.quickBooksLink.update({ where: { id: existing.id }, data: fields });
    return existing.id;
  }
  const created = await prisma.quickBooksLink.create({
    data: {
      ...fields,
      connectionId: ctx.connectionId,
      realmId: ctx.realmId,
      villageKind: "customer",
      villageId: customer.id,
    },
    select: { id: true },
  });
  return created.id;
}

async function logFailure(
  ctx: SyncContext,
  customer: VillageCustomer,
  action: "create" | "update",
  outcome: Exclude<WriteOutcome, { ok: true }>,
  linkId: string | null,
): Promise<void> {
  await recordSyncEventOnce(
    {
      connectionId: ctx.connectionId,
      linkId,
      villageKind: "customer",
      villageId: customer.id,
      action,
      status: "failed",
      errorCode: outcome.code ?? String(outcome.status),
      intuitTid: outcome.intuitTid,
      message: outcome.message,
    },
    ctx.lastEvents,
  );
}

async function create(
  ctx: SyncContext,
  customer: VillageCustomer,
  existing: ScopeLink | undefined,
): Promise<void> {
  // Every candidate is tried in order, even names the company list shows as
  // taken: when a step retries after Intuit made the customer but before the
  // link was saved, that name now shows as taken, and skipping it would send
  // the next name with a new requestid and make a second customer. Trying it
  // again with its own requestid gets Intuit's first answer back instead.
  // After QuickBooks turned the create down, the next try gets new ids
  // (request-ids.ts); a timeout keeps them.
  const names = customerNameCandidates(customer);
  const ids = await loadRequestIds(ctx.connectionId, [
    ctx.connectionId,
    ctx.realmId,
    "customer",
    customer.id,
  ]);
  await ctx.pace();
  const outcome = await createWithNames(names, (name) =>
    saveQboCustomer(ctx.connectionId, customerCreateBody(customer, name), ids.id([name])),
  );
  if (!outcome.ok) {
    await ids.rejected();
    return logFailure(ctx, customer, "create", outcome, existing?.id ?? null);
  }
  const linkId = await saveLink(ctx, customer, existing, {
    qboId: outcome.saved.id,
    qboName: outcome.saved.name,
    syncToken: outcome.saved.syncToken,
    matchMethod: "created",
    pushed: true,
  });
  await recordSyncEvent({
    connectionId: ctx.connectionId,
    linkId,
    villageKind: "customer",
    villageId: customer.id,
    action: "create",
    status: "sent",
  });
}

async function update(ctx: SyncContext, customer: VillageCustomer, link: ScopeLink): Promise<void> {
  const hash = customerHash(customer);
  const nameChanged = hashNamePart(link.lastPushedHash) !== hashNamePart(hash);
  const fieldsChanged = hashFieldsPart(link.lastPushedHash) !== hashFieldsPart(hash);
  const names: (string | null)[] = nameChanged
    ? [...customerNameCandidates(customer), null]
    : [null];
  const probe = customerUpdateBody(customer, { qboId: link.qboId!, syncToken: "0" }, null);
  // Nothing Village would send (say, the email was cleared): remember the
  // new state without a call, since Village never blanks QuickBooks fields.
  if (!nameChanged && (!fieldsChanged || Object.keys(probe).length <= 3)) {
    await prisma.quickBooksLink.update({ where: { id: link.id }, data: { lastPushedHash: hash } });
    return;
  }
  await ctx.pace();
  const outcome = await updateWithRetry({
    connectionId: ctx.connectionId,
    entity: "customer",
    qboId: link.qboId!,
    syncToken: link.syncToken ?? "0",
    names,
    write: (syncToken: string, name: string | null): Promise<SavedEntity> =>
      saveQboCustomer(
        ctx.connectionId,
        customerUpdateBody(customer, { qboId: link.qboId!, syncToken }, name),
      ),
  });
  if (!outcome.ok) {
    // Deleted, merged or turned off in QuickBooks: stop until the next edit.
    await prisma.quickBooksLink.update({ where: { id: link.id }, data: { lastPushedHash: hash } });
    return logFailure(ctx, customer, "update", outcome, link.id);
  }
  await prisma.quickBooksLink.update({
    where: { id: link.id },
    data: {
      syncToken: outcome.saved.syncToken.slice(0, 32),
      qboName: outcome.saved.name.slice(0, 500),
      lastPushedHash: hash,
      lastPushedAt: ctx.now(),
    },
  });
  await recordSyncEvent({
    connectionId: ctx.connectionId,
    linkId: link.id,
    villageKind: "customer",
    villageId: customer.id,
    action: "update",
    status: "sent",
  });
}

export async function syncCustomers(
  ctx: SyncContext,
  customers: readonly VillageCustomer[],
  links: Map<string, ScopeLink>,
): Promise<Done> {
  const linkOf = (customer: VillageCustomer) => links.get(linkKey("customer", customer.id));
  const unlinked = customers.filter((customer) => !linkOf(customer));
  const toCreate: VillageCustomer[] = customers.filter((c) => {
    const link = linkOf(c);
    return link?.matchMethod === "owner_new" && !link.qboId;
  });

  if (unlinked.length > 0) {
    const matches = matchCustomers(
      unlinked,
      await ctx.qboCustomers(),
      linkedCustomerQboIds(links.values()),
    );
    for (const customer of unlinked) {
      const match = matches.get(customer.id)!;
      if (match.kind === "new") {
        toCreate.push(customer);
      } else if (match.kind === "check") {
        await recordSyncEventOnce(
          {
            connectionId: ctx.connectionId,
            villageKind: "customer",
            villageId: customer.id,
            action: "match",
            status: "needs_owner",
            errorCode: TWO_MATCHES,
            message: `${match.candidates.length} possible matches in QuickBooks`,
          },
          ctx.lastEvents,
        );
      } else {
        const linkId = await saveLink(ctx, customer, undefined, {
          qboId: match.qbo.id,
          qboName: match.qbo.displayName,
          syncToken: match.qbo.syncToken,
          matchMethod: match.method,
          pushed: false,
        });
        await recordSyncEvent({
          connectionId: ctx.connectionId,
          linkId,
          villageKind: "customer",
          villageId: customer.id,
          action: "match",
          status: "sent",
          message: `Matched by ${match.method}`,
        });
      }
    }
  }

  for (const customer of toCreate) {
    if (!takeWrite(ctx)) return "more";
    await create(ctx, customer, linkOf(customer));
  }

  for (const customer of customers) {
    const link = linkOf(customer);
    if (!link?.qboId || link.lastPushedHash === customerHash(customer)) continue;
    if (!takeWrite(ctx)) return "more";
    await update(ctx, customer, link);
  }
  return "done";
}
