// An owner's renewal offer that Village hasn't saved yet. settle_plan_renewal
// writes it to the renewal's Needs You item BEFORE texting, marks it texted
// once the text goes, and clears it once Village saves the offer. Until then
// the renewal still holds the pre-offer price, so a yes must never renew at
// it: a yes to a texted offer saves the offer first, and a yes while the
// offer isn't known to be texted goes to the owner. A retry from the owner
// saves a texted offer without texting again. If Village never saves it, the
// item is retitled "Offer not saved" so the owner sees it.

import { Prisma } from "@prisma/client";

import { createInboxTask, resolveInboxTask } from "@/lib/inbox/create-inbox-task";
import { prisma } from "@/lib/prisma";
import { markRenewalTextSent } from "@/lib/provider/public-write";

import { findCustomerConversation, recordRenewalEvent } from "./renewal-events";
import { renewalMoney } from "./renewal-copy";
import { PLAN_RENEWAL_TASK_TRIGGER } from "./renewal-needs-you";
import type { RenewalRow } from "./renewal-rows";
import { offerVillageRenewalPrice, type RenewalSwitch } from "./village-renewals";

export type PendingOffer = {
  priceCents: number;
  change: RenewalSwitch | null;
  /** ISO: the deadline the text named. */
  respondBy: string;
  /** The text's comms message id (the ask a yes answers). */
  messageId: string | null;
  /** The text's idempotency key, so a retry never texts again. */
  offerKey: string;
  /** True once the offer text went. Written before the text goes, as false. */
  texted: boolean;
};

function parse(raw: unknown): PendingOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.priceCents !== "number" || typeof p.respondBy !== "string" || typeof p.offerKey !== "string") {
    return null;
  }
  const c = p.change as Record<string, unknown> | null | undefined;
  const frequency = c?.frequency === "weekly" || c?.frequency === "monthly" ? c.frequency : null;
  const change: RenewalSwitch | null =
    frequency && typeof c?.interval === "number" ? { frequency, interval: c.interval } : null;
  return {
    priceCents: p.priceCents,
    change,
    respondBy: p.respondBy,
    messageId: typeof p.messageId === "string" ? p.messageId : null,
    offerKey: p.offerKey,
    texted: p.texted === true,
  };
}

// Every open item for the renewal: a later Needs You item (a no, a change)
// can sit on another thread, so the offer is looked for on all of them.
async function findTasks(tenantId: string, renewalId: string) {
  return prisma.inboxTask.findMany({
    where: {
      tenantId,
      status: { in: ["open", "processing"] },
      metadata: { path: ["renewalId"], equals: renewalId } as Prisma.JsonFilter,
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, metadata: true, referencedConversationId: true, subjectActorId: true },
  });
}

const metaOf = (task: { metadata: unknown }) =>
  task.metadata && typeof task.metadata === "object" && !Array.isArray(task.metadata)
    ? (task.metadata as Record<string, unknown>)
    : {};

export async function loadPendingOffer(tenantId: string, renewalId: string): Promise<PendingOffer | null> {
  for (const task of await findTasks(tenantId, renewalId)) {
    const pending = parse(metaOf(task).pendingOffer);
    if (pending) return pending;
  }
  return null;
}

/** True when this pending offer is the one the owner is making again. */
export function samePendingOffer(
  pending: PendingOffer,
  offer: { priceCents: number; change: RenewalSwitch | null },
): boolean {
  return (
    pending.priceCents === offer.priceCents &&
    (pending.change?.frequency ?? null) === (offer.change?.frequency ?? null) &&
    (pending.change?.interval ?? null) === (offer.change?.interval ?? null)
  );
}

/**
 * Show the unsaved offer on the renewal's Needs You item as "Offer not saved"
 * (bumping the open item, or filing one on the customer's thread, else the
 * owner's), keeping the offer on it.
 */
export async function savePendingOffer(input: {
  row: RenewalRow;
  offer: PendingOffer;
  ownerConversationId: string;
}): Promise<boolean> {
  const { row, offer } = input;
  const [existing] = await findTasks(row.providerProfileId, row.id);
  const found = existing
    ? null
    : await findCustomerConversation(row.providerProfileId, row.customerPhone);
  const conversationId =
    existing?.referencedConversationId ?? found?.conversationId ?? input.ownerConversationId;
  const subjectActorId = existing?.subjectActorId ?? found?.customerActorId ?? null;
  const result = await createInboxTask({
    tenantId: row.providerProfileId,
    kind: "callback_requested",
    title: `Offer not saved: ${row.customerName}`,
    preview: `Texted an offer at ${renewalMoney(offer.priceCents)} a visit, but it didn't save. Try the offer again; they won't get a second text.`,
    referencedConversationId: conversationId,
    subjectActorId,
    metadata: {
      ...(existing ? metaOf(existing) : {}),
      trigger: PLAN_RENEWAL_TASK_TRIGGER,
      renewalId: row.id,
      situation: "offer_unsaved",
      customerName: row.customerName,
      pendingOffer: offer,
    },
  });
  return result.ok;
}

/**
 * Write the offer to the renewal's open Needs You item before texting it (a
 * yes in the window after the text can then never renew at the old price).
 * With no open item, files one ("Offer not saved", true if the rest never
 * happens) and returns its id so a text that doesn't go can close it.
 */
export async function stagePendingOffer(input: {
  row: RenewalRow;
  offer: PendingOffer;
  ownerConversationId: string;
}): Promise<StagedOffer> {
  const tasks = await findTasks(input.row.providerProfileId, input.row.id);
  // An earlier offer the customer already has (texted, never saved) comes
  // back if this one's text doesn't go.
  const previous = tasks.map((t) => parse(metaOf(t).pendingOffer)).find((p) => p !== null) ?? null;
  const [existing] = tasks;
  if (existing) {
    for (const task of tasks.slice(1)) {
      const meta = { ...metaOf(task) };
      if (!("pendingOffer" in meta)) continue;
      delete meta.pendingOffer;
      await prisma.inboxTask.update({ where: { id: task.id }, data: { metadata: meta as Prisma.InputJsonValue } });
    }
    await prisma.inboxTask.update({
      where: { id: existing.id },
      data: { metadata: { ...metaOf(existing), pendingOffer: input.offer } as Prisma.InputJsonValue },
    });
    return { ok: true, createdTaskId: null, previous };
  }
  const ok = await savePendingOffer(input);
  if (!ok) return { ok: false, createdTaskId: null, previous };
  const [created] = await findTasks(input.row.providerProfileId, input.row.id);
  return { ok: Boolean(created), createdTaskId: created?.id ?? null, previous };
}

export type StagedOffer = { ok: boolean; createdTaskId: string | null; previous: PendingOffer | null };

/** The offer's text went: note it, with its message id (the ask a yes answers). */
export async function markPendingOfferTexted(input: {
  tenantId: string;
  renewalId: string;
  offerKey: string;
  messageId: string | null;
}): Promise<boolean> {
  for (const task of await findTasks(input.tenantId, input.renewalId)) {
    const meta = metaOf(task);
    const pending = parse(meta.pendingOffer);
    if (!pending || pending.offerKey !== input.offerKey) continue;
    await prisma.inboxTask.update({
      where: { id: task.id },
      data: {
        metadata: {
          ...meta,
          pendingOffer: { ...pending, texted: true, messageId: input.messageId },
        } as Prisma.InputJsonValue,
      },
    });
    return true;
  }
  return false;
}

/** True while this offer (by its text's key) still waits on a Needs You item. */
export async function pendingOfferWaits(tenantId: string, renewalId: string, offerKey: string): Promise<boolean> {
  const pending = await loadPendingOffer(tenantId, renewalId);
  return pending?.offerKey === offerKey;
}

/**
 * The text didn't go: forget the staged offer (putting back an earlier offer
 * the customer already has), and close the item filed for it.
 */
export async function dropPendingOffer(input: {
  tenantId: string;
  renewalId: string;
  staged: Pick<StagedOffer, "createdTaskId" | "previous">;
}): Promise<void> {
  if (input.staged.previous) {
    const [task] = await findTasks(input.tenantId, input.renewalId);
    if (task) {
      await prisma.inboxTask.update({
        where: { id: task.id },
        data: { metadata: { ...metaOf(task), pendingOffer: input.staged.previous } as Prisma.InputJsonValue },
      });
    }
    return;
  }
  await clearPendingOffer(input.tenantId, input.renewalId);
  const createdTaskId = input.staged.createdTaskId;
  if (createdTaskId) {
    await resolveInboxTask({ tenantId: input.tenantId, taskId: createdTaskId, action: "resolve" });
  }
}

/** Forget the pending offer once Village has it. */
export async function clearPendingOffer(tenantId: string, renewalId: string): Promise<void> {
  for (const task of await findTasks(tenantId, renewalId)) {
    const meta = { ...metaOf(task) };
    if (!("pendingOffer" in meta)) continue;
    delete meta.pendingOffer;
    await prisma.inboxTask.update({
      where: { id: task.id },
      data: { metadata: meta as Prisma.InputJsonValue },
    });
  }
}

/** Save a pending offer in Village. Retried; true once it's saved. */
export async function savePendingOfferInVillage(input: {
  tenantId: string;
  renewalId: string;
  offer: Pick<PendingOffer, "priceCents" | "change" | "respondBy">;
}): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await offerVillageRenewalPrice({
      providerProfileId: input.tenantId,
      renewalId: input.renewalId,
      priceCents: input.offer.priceCents,
      change: input.offer.change,
      respondBy: new Date(input.offer.respondBy),
    });
    if (res.ok) return true;
    if (res.status >= 400 && res.status < 500) return false;
  }
  return false;
}

/**
 * Save a pending offer in Village and record it as sent, as if it had saved
 * the first time: the ask is the offer's text. True once Village has it; the
 * caller decides what happens to the Needs You item.
 */
export async function commitPendingOffer(input: { row: RenewalRow; pending: PendingOffer }): Promise<boolean> {
  const { row, pending } = input;
  const saved = await savePendingOfferInVillage({
    tenantId: row.providerProfileId,
    renewalId: row.id,
    offer: pending,
  });
  if (!saved) return false;
  await clearPendingOffer(row.providerProfileId, row.id);
  await markRenewalTextSent({
    tenantId: row.providerProfileId,
    renewalId: row.id,
    which: "offer",
    at: new Date(),
    messageId: pending.messageId,
  });
  await recordRenewalEvent({
    tenantId: row.providerProfileId,
    renewalId: row.id,
    moment: "offer_sent",
    summary: `Offered ${row.customerName} their spot at ${renewalMoney(pending.priceCents)} a visit`,
    messageId: pending.messageId,
    customerPhone: row.customerPhone,
  });
  return true;
}
