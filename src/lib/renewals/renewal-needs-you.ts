// Needs You items for renewal replies that need the owner:
// a customer who wants a change, and one who balked at the new price. The
// task carries the renewal id so the owner's decision (in chat or from the
// task) settles the right plan and closes the item.

import { Prisma } from "@prisma/client";

import { createInboxTask, resolveInboxTask } from "@/lib/inbox/create-inbox-task";
import { prisma } from "@/lib/prisma";

import { renewalMoney } from "./renewal-copy";
import type { RenewalRow } from "./renewal-rows";

export const PLAN_RENEWAL_TASK_TRIGGER = "plan_renewal";

/**
 * Why a renewal needs the owner:
 * - change: wants something different (another day, cadence, service);
 * - price, no: said no, with what
 *   they said; the owner picks End plan or Offer a price;
 * - late_yes: said yes after the plan stopped;
 * - save_failed: answered, but Village couldn't record it;
 * - autopay_off: kept their spot at a new price, but the card terms couldn't
 *   be updated, so Village turned autopay off (pay each visit by link).
 */
export type RenewalSituation = "change" | "price" | "no" | "late_yes" | "save_failed" | "autopay_off";

/** The two quick choices on a "Said no" item. */
export const SAID_NO_CHOICES = ["end_plan", "offer_price"] as const;

function sentence(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  return t ? t.replace(/[.!?]?$/, (m) => m || ".") : "";
}

/** Title and preview as drawn: "Wants a change" / "Said no", the name, then one line. */
export function renewalTaskCopy(
  row: Pick<RenewalRow, "customerName" | "oldPriceCents" | "newPriceCents">,
  situation: RenewalSituation,
  detail: string,
): { title: string; preview: string } {
  const what = sentence(detail);
  const name = row.customerName;
  switch (situation) {
    case "price":
    case "no": {
      const offer =
        situation === "price" && row.newPriceCents > row.oldPriceCents
          ? ` End the plan, or offer to keep ${renewalMoney(row.oldPriceCents)}?`
          : " End the plan, or offer a price?";
      return { title: `Said no: ${name}`, preview: `${what}${offer}`.trim().slice(0, 500) };
    }
    case "late_yes":
      return {
        title: `Late yes: ${name}`,
        preview: `Said yes after their plan stopped at the renewal deadline. ${what} Start a new plan for them?`
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 500),
      };
    case "save_failed":
      return {
        title: `Renewal answer not saved: ${name}`,
        preview: `${what} Their answer didn't save. Check their plan and let them know.`.trim().slice(0, 500),
      };
    case "autopay_off":
      return {
        title: `Autopay is off: ${name}`,
        preview: `Kept their spot at ${renewalMoney(row.newPriceCents)} a visit, but their card terms couldn't be updated, so each visit is paid by link. Send them a card link?`,
      };
    default:
      return { title: `Wants a change: ${name}`, preview: what.slice(0, 500) };
  }
}

export async function fileRenewalNeedsYou(input: {
  row: RenewalRow;
  situation: RenewalSituation;
  detail: string;
  conversationId: string;
  customerActorId: string;
  /** For a no: the reason they gave, kept for the owner. */
  noReason?: string | null;
}) {
  const { title, preview } = renewalTaskCopy(input.row, input.situation, input.detail);
  const pendingOffer = await openPendingOffer(input.row.providerProfileId, input.row.id);
  return createInboxTask({
    tenantId: input.row.providerProfileId,
    kind: "callback_requested",
    title,
    preview,
    referencedConversationId: input.conversationId,
    subjectActorId: input.customerActorId,
    metadata: {
      trigger: PLAN_RENEWAL_TASK_TRIGGER,
      renewalId: input.row.id,
      situation: input.situation,
      customerName: input.row.customerName,
      ...(input.noReason ? { noReason: input.noReason } : {}),
      ...(input.situation === "price" || input.situation === "no"
        ? { quickChoices: [...SAID_NO_CHOICES] }
        : {}),
      // An offer the customer has but Village hasn't saved (pending-offer.ts)
      // must outlive this item replacing the one that held it.
      ...(pendingOffer !== undefined ? { pendingOffer } : {}),
    },
  });
}

// Read raw so this file doesn't depend on pending-offer.ts (which files its
// own items through createInboxTask with this file's trigger).
async function openPendingOffer(tenantId: string, renewalId: string): Promise<unknown> {
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      status: { in: ["open", "processing"] },
      metadata: { path: ["renewalId"], equals: renewalId } as Prisma.JsonFilter,
    },
    orderBy: { createdAt: "desc" },
    select: { metadata: true },
  });
  for (const task of tasks) {
    const meta = task.metadata as Record<string, unknown> | null;
    if (meta && typeof meta === "object" && meta.pendingOffer) return meta.pendingOffer;
  }
  return undefined;
}

/** Close the renewal's open Needs You item once the owner decided. */
export async function resolveRenewalNeedsYou(input: {
  tenantId: string;
  renewalId: string;
  resolvedByActorId?: string | null;
}): Promise<number> {
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId: input.tenantId,
      status: { in: ["open", "processing"] },
      metadata: { path: ["renewalId"], equals: input.renewalId } as Prisma.JsonFilter,
    },
    select: { id: true },
  });
  for (const task of tasks) {
    await resolveInboxTask({
      tenantId: input.tenantId,
      taskId: task.id,
      action: "resolve",
      resolvedByActorId: input.resolvedByActorId ?? null,
    });
  }
  return tasks.length;
}

/**
 * The deadline ended the plan: close its open items (a "Said no" has nothing
 * left to decide). If one held an offer the customer was texted but Village
 * never saved (pendingOffer, settle_plan_renewal), the owner hears about it
 * instead of the item closing quietly: the customer may still be expecting it.
 */
export async function closeRenewalNeedsYouAtDeadline(
  row: Pick<RenewalRow, "id" | "providerProfileId" | "customerName">,
): Promise<{ closed: number; offerNotSaved: boolean }> {
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId: row.providerProfileId,
      status: { in: ["open", "processing"] },
      metadata: { path: ["renewalId"], equals: row.id } as Prisma.JsonFilter,
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      metadata: true,
      referencedConversationId: true,
      subjectActorId: true,
    },
  });
  const withOffer = tasks.find((t) => {
    const offer = (t.metadata as Record<string, unknown> | null)?.pendingOffer as Record<string, unknown> | undefined;
    // A staged offer whose text never went is nothing the customer expects.
    return typeof offer?.priceCents === "number" && offer.texted !== false;
  });
  for (const task of tasks) {
    await resolveInboxTask({
      tenantId: row.providerProfileId,
      taskId: task.id,
      action: "resolve",
    });
  }
  if (!withOffer) return { closed: tasks.length, offerNotSaved: false };
  const offer = (withOffer.metadata as Record<string, unknown>).pendingOffer as { priceCents: number };
  await createInboxTask({
    tenantId: row.providerProfileId,
    kind: "callback_requested",
    title: `Offer not saved before the deadline: ${row.customerName}`,
    preview: `Their plan ended at the renewal deadline before the ${renewalMoney(offer.priceCents)} a visit offer you texted them saved. Want to start a new plan for them?`,
    referencedConversationId: withOffer.referencedConversationId,
    subjectActorId: withOffer.subjectActorId,
    metadata: {
      trigger: PLAN_RENEWAL_TASK_TRIGGER,
      renewalId: row.id,
      situation: "offer_not_saved_by_deadline",
      customerName: row.customerName,
      // Not "pendingOffer": the plan ended, so nothing may save this offer now.
      unsavedOffer: offer,
    },
  });
  return { closed: tasks.length, offerNotSaved: true };
}
