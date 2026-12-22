import "server-only";

import { prisma } from "@/records/lib/prisma";
import { QboApiError } from "@/records/lib/quickbooks/api";
import {
  accountLookups,
  DEPOSIT_ACCOUNTS,
  ensureDepositAccount,
  ensureRefundItem,
  type KnownAccounts,
} from "@/records/lib/quickbooks/deposit-accounts";
import {
  isStanding,
  loadLines,
  loadPayoutLinks,
  loadPayouts,
  loadPlanInvoices,
  loadRefundLinks,
  loadReturned,
  type PayoutRow,
  type TxnLink,
} from "@/records/lib/quickbooks/deposit-load";
import {
  bodyHash,
  DELETED_HASH,
  depositBody,
  journalEntryBody,
  payoutArrivalDay,
  refundReceiptBody,
  type AccountIds,
} from "@/records/lib/quickbooks/deposit-payloads";
import { classifyLine, planDeposit, type DepositPlan } from "@/records/lib/quickbooks/deposit-plan";
import {
  createQboTxn,
  deleteQboTxn,
  readQboTxnSyncToken,
  type DepositEntity,
} from "@/records/lib/quickbooks/deposit-transactions";
import {
  mirrorQuickBooksEvent,
  quickBooksSettingsUrl,
  type QuickBooksNeedsYouEvent,
  type QuickBooksPayoutCause,
} from "@/records/lib/quickbooks/needs-you";
import { isPermanent, STALE_OBJECT } from "@/records/lib/quickbooks/push-records";
import { loadRequestIds, type RequestIds } from "@/records/lib/quickbooks/request-ids";
import { takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import {
  loadLastEvents,
  recordSyncEvent,
  setNeedsYouUnsent,
  type LastEvent,
} from "@/records/lib/quickbooks/sync-events";
import type { SavedTxn } from "@/records/lib/quickbooks/transactions";

/**
 * The deposit pass, after invoices and payments. One QuickBooks
 * deposit per Stripe payout, built by planDeposit:
 *
 * - Only a paid automatic payout that arrived on or after the send-from date
 *   and whose lines Village has all captured (payout.reconciliation_completed).
 * - Only once every payment in it is in QuickBooks; until then it waits and
 *   the hourly sweep tries again.
 * - Refund receipts go first, then the deposit (or a journal entry for a
 *   payout below $0), each with a requestid per record so a retry never
 *   makes a second one. The id changes only after QuickBooks turned the
 *   create down (request-ids.ts), so the owner's fix isn't met with the
 *   cached refusal.
 * - Needs You goes to comms with the event that calls for it; one comms
 *   didn't take is kept as unsent and sent again on a later pass.
 * - An instant or manual payout isn't itemized by Stripe: one Needs You item.
 * - A payout that fails after its deposit went: the deposit is deleted
 *   (QuickBooks has no void for a deposit; deleting puts its payments back
 *   in Undeposited Funds) and the owner gets a Needs You item. Its money
 *   comes back in a later payout, which deposits those payments again.
 */

type Done = "done" | "more";

export type DepositPassInput = {
  providerProfileId: string;
  timeZone: string;
  from: Date;
  connection: {
    depositAccountId: string | null;
    refundItemId: string | null;
    accounts: KnownAccounts;
  };
};

const ENTITY: Record<string, DepositEntity> = {
  Deposit: "deposit",
  JournalEntry: "journalentry",
};

/**
 * One id per record (a payout's deposit or journal entry, a refund
 * receipt) in this company: a retry of the same request gets Intuit's first
 * answer, never a second deposit, even when a line changed in between. After
 * QuickBooks turns it down the next try gets a new one.
 */
export function depositRequestIds(
  ctx: Pick<SyncContext, "connectionId" | "realmId">,
  entity: DepositEntity,
  villageId: string,
): Promise<RequestIds> {
  return loadRequestIds(ctx.connectionId, [ctx.connectionId, ctx.realmId, entity, villageId]);
}

export async function syncDeposits(ctx: SyncContext, input: DepositPassInput): Promise<Done> {
  const links = await loadPayoutLinks(ctx.connectionId, ctx.realmId);
  const standing = [...links.values()].filter(isStanding).map((link) => link.villageId);
  const payouts = await loadPayouts(input.providerProfileId, input.from, standing);
  const last = await loadLastEvents(
    ctx.connectionId,
    payouts.map((row) => row.id),
  );
  const pass = new DepositPass(ctx, input, links, last);
  for (const payout of payouts) {
    if ((await pass.payout(payout)) === "more") return "more";
  }
  return "done";
}

class DepositPass {
  private readonly lookups;
  private readonly known: { refundItemId: string | null };

  constructor(
    private readonly ctx: SyncContext,
    private readonly input: DepositPassInput,
    private readonly links: Map<string, TxnLink>,
    private readonly last: Map<string, LastEvent>,
  ) {
    this.lookups = accountLookups(ctx.connectionId);
    this.known = { refundItemId: input.connection.refundItemId };
  }

  async payout(payout: PayoutRow): Promise<Done> {
    await this.resendAfterSent(payout);
    const link = this.links.get(payout.id);
    if (payout.status === "failed" || payout.status === "canceled") {
      return isStanding(link) ? this.remove(payout, link!) : "done";
    }
    // Sent, or taken back after a failure: a payout is never deposited twice.
    if (link?.qboId) return "done";
    if (payout.status !== "paid") return "done";
    if (!payout.automatic) {
      await this.hold(payout, "payout_not_itemized", "payout_not_itemized");
      return "done";
    }
    if (!payout.reconciledAt) return "done";
    if (!this.input.connection.depositAccountId) {
      await this.hold(payout, "deposit_account", "deposit_account");
      return "done";
    }
    return this.deposit(payout, this.input.connection.depositAccountId);
  }

  // ─── Events ───────────────────────────────────────────────────────────────

  /** Sends each message in turn; false when comms didn't take one. */
  private async deliver(messages: readonly QuickBooksNeedsYouEvent[]): Promise<boolean> {
    for (const message of messages) {
      if (!(await mirrorQuickBooksEvent(this.input.providerProfileId, message))) return false;
    }
    return true;
  }

  /**
   * One event, written once while it says the same thing, with the Needs You
   * messages it calls for. Those go to comms first and the event records
   * whether they got there; a hold comms didn't take goes again the next
   * time the same hold comes round, the rest through resendAfterSent.
   */
  private async note(
    villageKind: "stripe_payout" | "invoice_refund",
    villageId: string,
    event: {
      linkId?: string | null;
      action: "create" | "void";
      status: "sent" | "waiting" | "failed" | "needs_owner";
      errorCode?: string | null;
      intuitTid?: string | null;
      message?: string | null;
    },
    needsYou: (previous: LastEvent | undefined) => QuickBooksNeedsYouEvent[] = () => [],
  ): Promise<{ written: boolean; previous: LastEvent | undefined }> {
    const key = `${villageKind}:${villageId}`;
    const previous = this.last.get(key);
    const errorCode = event.errorCode ?? null;
    if (
      event.status !== "sent" &&
      previous?.status === event.status &&
      previous.errorCode === errorCode
    ) {
      if (previous.needsYouUnsent && previous.id) {
        const messages = needsYou(previous);
        if (messages.length > 0 && (await this.deliver(messages))) {
          await setNeedsYouUnsent([previous.id], false);
          previous.needsYouUnsent = false;
        }
      }
      return { written: false, previous };
    }
    const messages = needsYou(previous);
    const delivered = messages.length === 0 || (await this.deliver(messages));
    const id = await recordSyncEvent({
      connectionId: this.ctx.connectionId,
      villageKind,
      villageId,
      ...event,
      needsYouUnsent: !delivered,
    });
    // The new event carries whatever the old one still owed comms.
    if (previous?.needsYouUnsent && previous.id) await setNeedsYouUnsent([previous.id], false);
    this.last.set(key, {
      id: id ?? undefined,
      action: event.action,
      status: event.status,
      errorCode,
      needsYouUnsent: !delivered,
    });
    return { written: true, previous };
  }

  /**
   * A deposit that went (or one taken back out) whose Needs You message
   * comms didn't take: the payout has nothing left to send, so this is the
   * only path that comes back to it.
   */
  private async resendAfterSent(payout: PayoutRow): Promise<void> {
    const last = this.last.get(`stripe_payout:${payout.id}`);
    if (!last?.needsYouUnsent || last.status !== "sent" || !last.id) return;
    const messages: QuickBooksNeedsYouEvent[] =
      last.action === "void"
        ? [this.failedItem(payout)]
        : [{ kind: "payout_resolved", payoutId: payout.id }];
    if (last.action !== "void") {
      const plan = await this.plan(payout);
      if (plan.state === "ready" && plan.toCheck.length > 0) {
        messages.push(this.toCheckItem(payout, plan.toCheck.length));
      }
    }
    if (!(await this.deliver(messages))) return;
    await setNeedsYouUnsent([last.id], false);
    last.needsYouUnsent = false;
  }

  private failedItem(payout: PayoutRow): QuickBooksNeedsYouEvent {
    return {
      kind: "payout_needs_owner",
      cause: "payout_failed",
      causeKey: "payout_failed",
      name: null,
      detail: null,
      payout: this.payoutRef(payout),
      actionUrl: quickBooksSettingsUrl(),
    };
  }

  private toCheckItem(payout: PayoutRow, count: number): QuickBooksNeedsYouEvent {
    return {
      kind: "payout_needs_owner",
      cause: "payout_to_check",
      causeKey: "payout_to_check",
      name: null,
      detail: null,
      payout: this.payoutRef(payout, count),
      actionUrl: quickBooksSettingsUrl(),
    };
  }

  private payoutRef(payout: PayoutRow, toCheckCount?: number) {
    return {
      id: payout.id,
      arrivalDate: payoutArrivalDay(payout.arrivalDate),
      amountCents: payout.amountCents,
      ...(toCheckCount ? { toCheckCount } : {}),
    };
  }

  /** One event (written once per cause) and its Needs You item. */
  private async hold(
    payout: PayoutRow,
    cause: QuickBooksPayoutCause,
    causeKey: string,
    extras: { err?: QboApiError | null; name?: string | null } = {},
  ): Promise<void> {
    const failed = Boolean(extras.err);
    const item: QuickBooksNeedsYouEvent = {
      kind: "payout_needs_owner",
      cause,
      causeKey,
      name: extras.name ?? null,
      detail: extras.err?.detail ?? null,
      payout: this.payoutRef(payout),
      actionUrl: quickBooksSettingsUrl(),
    };
    await this.note(
      "stripe_payout",
      payout.id,
      {
        action: "create",
        status: failed ? "failed" : "needs_owner",
        // The cause key, not just the cause: a second account turned off is
        // its own decision and must not read as a repeat of the first.
        errorCode: extras.err ? (extras.err.code ?? String(extras.err.status)) : causeKey,
        intuitTid: extras.err?.intuitTid ?? null,
        message: extras.err ? (extras.err.detail ?? extras.err.message) : causeKey,
      },
      () => [item],
    );
  }

  // ─── Deposit ──────────────────────────────────────────────────────────────

  private async plan(payout: PayoutRow): Promise<DepositPlan> {
    const lines = await loadLines(this.input.providerProfileId, payout.id);
    const returnedIds = lines
      .filter((line) => classifyLine(line) === "payout_return" && line.sourceId)
      .map((line) => line.sourceId!);
    const returned = await loadReturned(this.input.providerProfileId, returnedIds, this.links);
    const all = [...lines, ...returned.lines];
    const invoiceIds = [
      ...new Set(all.flatMap((line) => (line.invoiceId ? [line.invoiceId] : []))),
    ];
    const [invoices, refundLinks] = await Promise.all([
      loadPlanInvoices({
        providerProfileId: this.input.providerProfileId,
        connectionId: this.ctx.connectionId,
        realmId: this.ctx.realmId,
        from: this.input.from,
        invoiceIds,
      }),
      loadRefundLinks(
        this.ctx.connectionId,
        this.ctx.realmId,
        all.filter((line) => classifyLine(line) === "refund").map((line) => line.id),
      ),
    ]);
    return planDeposit({
      payout,
      lines,
      invoices,
      refundReceipts: new Set(refundLinks.keys()),
      returned: returned.returned,
    });
  }

  private async deposit(payout: PayoutRow, bankAccountId: string): Promise<Done> {
    const plan = await this.plan(payout);
    if (plan.state === "wait") {
      // The invoice's own Needs You item says why, if it's stuck.
      await this.note("stripe_payout", payout.id, {
        action: "create",
        status: "waiting",
        errorCode: plan.reason,
        message: `invoice ${plan.invoiceId}`,
      });
      return "done";
    }
    if (plan.state === "totals") {
      await this.hold(payout, "deposit_rejected", "deposit_rejected:totals", {
        err: new QboApiError(
          `The payout's lines add up to ${plan.linesCents} cents, not ${plan.payoutCents}`,
          400,
          null,
          "totals_mismatch",
        ),
      });
      return "done";
    }

    // Accounts first (found or made once), then refund receipts, then the deposit.
    const accounts: Partial<AccountIds> = {};
    for (const role of plan.roles) {
      const ensured = await ensureDepositAccount(
        this.ctx,
        this.lookups,
        this.input.connection.accounts,
        role,
      );
      if (ensured.state === "more") return "more";
      if (ensured.state === "off") {
        await this.hold(payout, "account_off", `account_off:${role}`, { name: ensured.name });
        return "done";
      }
      if (ensured.state === "failed") {
        await this.hold(payout, "deposit_rejected", `deposit_rejected:account`, {
          err: ensured.err,
          name: DEPOSIT_ACCOUNTS[role].name,
        });
        return "done";
      }
      accounts[role] = ensured.id;
    }

    // Each refund's own newest event, so a receipt QuickBooks keeps turning
    // down is written once, not once a pass.
    const unseen = plan.refunds
      .map((refund) => refund.lineId)
      .filter((id) => !this.last.has(`invoice_refund:${id}`));
    if (unseen.length > 0) {
      for (const [k, v] of await loadLastEvents(this.ctx.connectionId, unseen)) {
        if (k.startsWith("invoice_refund:")) this.last.set(k, v);
      }
    }

    for (const refund of plan.refunds) {
      const item = await ensureRefundItem(this.ctx, this.known);
      if (item.state === "more") return "more";
      if (item.state !== "ok") {
        await this.hold(payout, "deposit_rejected", "deposit_rejected:refund_item", {
          err: item.state === "failed" ? item.err : null,
        });
        return "done";
      }
      if (!takeWrite(this.ctx)) return "more";
      await this.ctx.pace();
      const body = refundReceiptBody({
        refund,
        refundItemId: item.id,
        refundsClearingAccountId: accounts.refunds_clearing!,
        timeZone: this.input.timeZone,
        stripePayoutId: payout.stripePayoutId,
      });
      const hash = bodyHash(body);
      const ids = await depositRequestIds(this.ctx, "refundreceipt", refund.lineId);
      let saved: SavedTxn;
      try {
        saved = await createQboTxn(this.ctx.connectionId, "refundreceipt", body, ids.id());
      } catch (err) {
        if (!isPermanent(err)) throw err;
        await ids.rejected();
        await this.note("invoice_refund", refund.lineId, {
          action: "create",
          status: "failed",
          errorCode: err.code ?? String(err.status),
          intuitTid: err.intuitTid,
          message: err.detail ?? err.message,
        });
        await this.hold(payout, "deposit_rejected", `deposit_rejected:${err.code ?? err.status}`, {
          err,
        });
        return "done";
      }
      const row = await this.saveLink(
        "invoice_refund",
        refund.lineId,
        "RefundReceipt",
        saved,
        hash,
      );
      await this.note("invoice_refund", refund.lineId, {
        linkId: row.id,
        action: "create",
        status: "sent",
      });
    }

    const shape = plan.shape;
    const body =
      shape === "deposit"
        ? depositBody({
            stripePayoutId: payout.stripePayoutId,
            arrivalDate: payout.arrivalDate,
            bankAccountId,
            lines: plan.lines,
            accounts: accounts as AccountIds,
          })
        : journalEntryBody({
            stripePayoutId: payout.stripePayoutId,
            arrivalDate: payout.arrivalDate,
            bankAccountId,
            payoutCents: payout.amountCents,
            lines: plan.lines,
            accounts: accounts as AccountIds,
          });
    if (!takeWrite(this.ctx)) return "more";
    await this.ctx.pace();
    const entity: DepositEntity = shape === "deposit" ? "deposit" : "journalentry";
    const hash = bodyHash(body);
    const ids = await depositRequestIds(this.ctx, entity, payout.id);
    let saved: SavedTxn;
    try {
      saved = await createQboTxn(this.ctx.connectionId, entity, body, ids.id());
    } catch (err) {
      if (!isPermanent(err)) throw err;
      await ids.rejected();
      await this.hold(payout, "deposit_rejected", `deposit_rejected:${err.code ?? err.status}`, {
        err,
      });
      return "done";
    }
    const row = await this.saveLink(
      "stripe_payout",
      payout.id,
      shape === "deposit" ? "Deposit" : "JournalEntry",
      saved,
      hash,
    );
    await this.note(
      "stripe_payout",
      payout.id,
      { linkId: row.id, action: "create", status: "sent" },
      // Anything but a first-time send may have an item open: a hold can be
      // followed by a "waiting" event (the bank was picked, then a payment
      // wasn't in yet), so the newest event alone can't say. Comms ignores a
      // payout it holds no item for.
      (previous) => [
        ...(previous && (previous.status !== "sent" || previous.needsYouUnsent)
          ? [{ kind: "payout_resolved" as const, payoutId: payout.id }]
          : []),
        ...(plan.toCheck.length > 0 ? [this.toCheckItem(payout, plan.toCheck.length)] : []),
      ],
    );
    return "done";
  }

  // ─── Failed payout ────────────────────────────────────────────────────────

  private async remove(payout: PayoutRow, link: TxnLink): Promise<Done> {
    const entity = ENTITY[link.qboType] ?? "deposit";
    if (!takeWrite(this.ctx)) return "more";
    await this.ctx.pace();
    let syncToken = link.syncToken ?? "0";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await deleteQboTxn(this.ctx.connectionId, entity, { qboId: link.qboId!, syncToken });
        break;
      } catch (err) {
        if (!isPermanent(err)) throw err;
        if (err.code === STALE_OBJECT && attempt === 0) {
          const current = await readQboTxnSyncToken(
            this.ctx.connectionId,
            entity,
            link.qboId!,
          ).catch((readErr: unknown) => {
            // Deleted in QuickBooks between the two calls: nothing left to take out.
            if (isPermanent(readErr) && readErr.code === "610") return "gone" as const;
            throw readErr;
          });
          if (current === "gone") break;
          if (current) {
            syncToken = current;
            continue;
          }
        }
        // Already gone in QuickBooks (deleted by hand) counts as done; anything
        // else waits for the owner, who can delete it there.
        if (err.code !== "610") {
          await this.hold(
            payout,
            "deposit_rejected",
            `deposit_rejected:${err.code ?? err.status}`,
            {
              err,
            },
          );
          return "done";
        }
        break;
      }
    }
    await prisma.quickBooksLink.update({
      where: { id: link.id },
      data: { lastPushedHash: DELETED_HASH, lastPushedAt: this.ctx.now() },
    });
    this.links.set(payout.id, { ...link, lastPushedHash: DELETED_HASH });
    await this.note(
      "stripe_payout",
      payout.id,
      { linkId: link.id, action: "void", status: "sent" },
      () => [this.failedItem(payout)],
    );
    return "done";
  }

  // ─── Links ────────────────────────────────────────────────────────────────

  private async saveLink(
    villageKind: "stripe_payout" | "invoice_refund",
    villageId: string,
    qboType: "Deposit" | "JournalEntry" | "RefundReceipt",
    saved: SavedTxn,
    hash: string,
  ): Promise<TxnLink> {
    const data = {
      qboType,
      qboId: saved.id,
      syncToken: saved.syncToken.slice(0, 32),
      matchMethod: "created" as const,
      lastPushedHash: hash,
      lastPushedAt: this.ctx.now(),
    };
    const row = await prisma.quickBooksLink.upsert({
      where: {
        connectionId_realmId_villageKind_villageId: {
          connectionId: this.ctx.connectionId,
          realmId: this.ctx.realmId,
          villageKind,
          villageId,
        },
      },
      create: {
        ...data,
        connectionId: this.ctx.connectionId,
        realmId: this.ctx.realmId,
        villageKind,
        villageId,
      },
      update: data,
      select: {
        id: true,
        villageKind: true,
        villageId: true,
        qboType: true,
        qboId: true,
        syncToken: true,
        lastPushedHash: true,
      },
    });
    if (villageKind === "stripe_payout") this.links.set(villageId, row);
    return row;
  }
}
