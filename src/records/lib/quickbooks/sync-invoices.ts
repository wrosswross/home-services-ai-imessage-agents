import "server-only";

import type { LineItemType, Prisma, QuickBooksLinkKind } from "@/records/db/client";

import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import { prisma } from "@/records/lib/prisma";
import { fetchQboCompanyInfo, QboApiError } from "@/records/lib/quickbooks/api";
import {
  buildInvoiceLines,
  collectedCents,
  docNumberCandidates,
  DUPLICATE_DOC_NUMBER,
  invoiceCreateBody,
  invoiceFields,
  invoiceHash,
  invoiceUpdateBody,
  isUsCompany,
  paymentFields,
  paymentMethodOf,
  paymentUpdateBody,
  VOIDED_HASH,
  voidBody,
  type InvoiceForSync,
} from "@/records/lib/quickbooks/invoice-payloads";
import {
  mirrorQuickBooksEvent,
  quickBooksSettingsUrl,
  type QuickBooksCause,
  type QuickBooksNeedsYouEvent,
} from "@/records/lib/quickbooks/needs-you";
import { isPermanent, STALE_OBJECT } from "@/records/lib/quickbooks/push-records";
import { loadRequestIds } from "@/records/lib/quickbooks/request-ids";
import {
  ensureDiscountItem,
  ensurePaymentMethod,
  ensureTipItem,
  readPaymentMethodIds,
  specialLookups,
  type Ensured,
} from "@/records/lib/quickbooks/special-items";
import { once, takeWrite, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import {
  loadLastEvents,
  loadUnsentNeedsYou,
  recordSyncEvent,
  setNeedsYouUnsent,
  type LastEvent,
  type UnsentEvent,
} from "@/records/lib/quickbooks/sync-events";
import { sentInvoiceSince } from "@/records/lib/quickbooks/sync-scope";
import {
  readQboActive,
  readTxnSyncToken,
  saveQboInvoice,
  saveQboPayment,
  voidQboInvoice,
  type SavedTxn,
} from "@/records/lib/quickbooks/transactions";

/**
 * The invoice and payment pass, after items and customers.
 *
 * - An invoice goes once it counts as sent on or after the send-from date
 *   (drafts never; imported history never). Its customer must be linked
 *   first; a customer waiting on the owner's pick holds the invoice and
 *   raises one Needs You item for that customer.
 * - A sent invoice edited in Village is updated with the current SyncToken.
 *   A cancelled one is voided; a void QuickBooks refuses is held like any
 *   other failure (a Needs You item) and tried again each pass.
 * - A paid invoice gets one Payment applied to it, for the amount collected,
 *   into Undeposited Funds. A tip edited later updates both: a raised tip
 *   the invoice first, a lowered one the payment first, so QuickBooks never
 *   holds a payment bigger than its invoice.
 * - Needs You goes to comms with each event that changes it. When comms
 *   can't be reached the event is kept as unsent (needs_you_unsent) and the
 *   next pass, at the latest the hourly sweep's, sends it again.
 * - A booking prepayment invoice and an autopay charge are paid
 *   invoices like any other.
 * Refunds and disputes are handled by the deposit sync.
 */

type Done = "done" | "more";

const LINK_KINDS = [
  "customer",
  "provider_service",
  "service_package",
  "add_on",
  "invoice",
  "invoice_payment",
] as const satisfies readonly QuickBooksLinkKind[];

/** Invoices read per page; a pass walks every page, oldest first. */
const PAGE_SIZE = 500;

/** Unsent Needs You rows read per page, and a safety stop (2,000 rows a pass). */
const UNSENT_PAGE = 100;
const MAX_UNSENT_PAGES = 20;

type Link = {
  id: string;
  villageKind: QuickBooksLinkKind;
  villageId: string;
  qboId: string | null;
  qboName: string | null;
  syncToken: string | null;
  lastPushedHash: string | null;
  /** Payments only: the amount last sent. */
  lastPushedAmountCents?: number | null;
};

const LINK_SELECT = {
  id: true,
  villageKind: true,
  villageId: true,
  qboId: true,
  qboName: true,
  syncToken: true,
  lastPushedHash: true,
  lastPushedAmountCents: true,
} as const;

const INVOICE_SELECT = {
  id: true,
  invoiceNumber: true,
  status: true,
  customerId: true,
  customerName: true,
  customerEmail: true,
  totalCents: true,
  tipCents: true,
  serviceFeeCents: true,
  sentAt: true,
  paidAt: true,
  dueAt: true,
  createdAt: true,
  paymentSource: true,
  paymentMethod: true,
  notes: true,
  stripePaymentIntentId: true,
  source: true,
  importBatchId: true,
  lineItems: {
    orderBy: { sortOrder: "asc" },
    select: {
      type: true,
      referenceId: true,
      name: true,
      description: true,
      unitPriceCents: true,
      quantity: true,
      lineTotalCents: true,
    },
  },
} satisfies Prisma.InvoiceSelect;

export type InvoicePassInput = {
  providerProfileId: string;
  timeZone: string;
  from: Date;
  connection: {
    otherServicesItemId: string | null;
    tipItemId: string | null;
    discountItemId: string | null;
    paymentMethodIds: Prisma.JsonValue | null;
    /** CompanyInfo.Country; null until read (the pass reads it once when needed). */
    companyCountry: string | null;
  };
};

/** What an invoice's Needs You item shows; a void only knows these. */
type InvoiceRef = Pick<
  InvoiceForSync,
  "id" | "invoiceNumber" | "customerName" | "totalCents" | "tipCents"
>;

type VoidRow = InvoiceRef;

const key = (kind: string, id: string) => `${kind}:${id}`;

const ITEM_KIND: Partial<Record<LineItemType, QuickBooksLinkKind>> = {
  service: "provider_service",
  package: "service_package",
  addon: "add_on",
};

type Outcome = { ok: true; saved: SavedTxn } | { ok: false; err: QboApiError };

/** One write; a 5010 (changed in QuickBooks since) reads the SyncToken and tries once more. */
async function writeWithToken(
  ctx: SyncContext,
  entity: "invoice" | "payment",
  link: { qboId: string; syncToken: string | null },
  write: (syncToken: string) => Promise<SavedTxn>,
): Promise<Outcome> {
  let syncToken = link.syncToken ?? "0";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return { ok: true, saved: await write(syncToken) };
    } catch (err) {
      if (!isPermanent(err)) throw err;
      if (err.code !== STALE_OBJECT || attempt > 0) return { ok: false, err };
      const current = await readTxnSyncToken(ctx.connectionId, entity, link.qboId);
      if (!current) return { ok: false, err };
      syncToken = current;
    }
  }
  /* c8 ignore next */
  throw new Error("unreachable");
}

async function createWithDocNumbers(
  ctx: SyncContext,
  invoice: InvoiceForSync,
  fields: Record<string, unknown>,
): Promise<Outcome> {
  // A rejection counts, so the next pass's ids are new (request-ids.ts); a
  // timeout or 5xx throws and keeps them.
  const ids = await loadRequestIds(ctx.connectionId, [
    ctx.connectionId,
    ctx.realmId,
    "invoice",
    invoice.id,
  ]);
  let last: QboApiError | null = null;
  for (const docNumber of docNumberCandidates(invoice.invoiceNumber)) {
    try {
      const saved = await saveQboInvoice(
        ctx.connectionId,
        invoiceCreateBody(fields, docNumber),
        ids.id([docNumber]),
      );
      return { ok: true, saved };
    } catch (err) {
      if (!isPermanent(err)) throw err;
      if (err.code !== DUPLICATE_DOC_NUMBER) {
        await ids.rejected();
        return { ok: false, err };
      }
      last = err;
    }
  }
  await ids.rejected();
  return { ok: false, err: last ?? new QboApiError("No invoice number to send", 400, null) };
}

export async function syncInvoices(ctx: SyncContext, input: InvoicePassInput): Promise<Done> {
  const pass = await InvoicePass.load(ctx, input);
  return pass.run();
}

class InvoicePass {
  private readonly lookups;
  private readonly paymentMethodIds;
  private tipItemId: string | null;
  private discountItemId: string | null;

  private constructor(
    private readonly ctx: SyncContext,
    private readonly input: InvoicePassInput,
    private readonly invoices: InvoiceForSync[],
    private readonly voids: VoidRow[],
    private readonly links: Map<string, Link>,
    private readonly last: Map<string, LastEvent>,
  ) {
    this.lookups = specialLookups(ctx.connectionId);
    this.paymentMethodIds = readPaymentMethodIds(input.connection.paymentMethodIds);
    this.tipItemId = input.connection.tipItemId;
    this.discountItemId = input.connection.discountItemId;
    this.usCompany = once(() => this.readUsCompany());
  }

  /** Whether lines carry the US-only TaxCodeRef NON; read once a pass, only when needed. */
  private readonly usCompany: () => Promise<boolean>;

  /**
   * The country is read with the company name at connect. A connection made
   * before that (or whose read failed) reads CompanyInfo once here and keeps
   * it, "" when QuickBooks has none. A failed read counts as the US, which is
   * all Village connects today, and is tried again next pass.
   */
  private async readUsCompany(): Promise<boolean> {
    const known = this.input.connection.companyCountry;
    if (known !== null) return isUsCompany(known);
    try {
      const { country } = await fetchQboCompanyInfo(this.ctx.connectionId, this.ctx.realmId);
      // A company with no Country set is kept as "" (read, none given), so
      // it isn't read again every pass. isUsCompany counts it as the US.
      await prisma.quickBooksConnection.update({
        where: { id: this.ctx.connectionId },
        data: { companyCountry: country ?? "" },
      });
      return isUsCompany(country);
    } catch (err) {
      console.error("[quickbooks] company country read failed", {
        connectionId: this.ctx.connectionId,
        err: err instanceof Error ? err.message.slice(0, 200) : "unknown",
      });
      return true;
    }
  }

  /**
   * One page of sent invoices, oldest first. Paged by id cursor so a business
   * with more sent invoices than one page still gets its newer ones sent
   * (a fixed cap would read the same oldest rows every pass).
   */
  private static page(input: InvoicePassInput, after: string | null) {
    return prisma.invoice.findMany({
      where: { providerProfileId: input.providerProfileId, ...sentInvoiceSince(input.from) },
      select: INVOICE_SELECT,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: PAGE_SIZE,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
  }

  static async load(ctx: SyncContext, input: InvoicePassInput): Promise<InvoicePass> {
    const [rows, linkRows] = await Promise.all([
      InvoicePass.page(input, null),
      prisma.quickBooksLink.findMany({
        where: {
          connectionId: ctx.connectionId,
          realmId: ctx.realmId,
          villageKind: { in: [...LINK_KINDS] },
        },
        select: LINK_SELECT,
      }),
    ]);
    const links = new Map(linkRows.map((row) => [key(row.villageKind, row.villageId), row]));
    // Sent invoices cancelled in Village since: void them in QuickBooks.
    const toVoid = linkRows
      .filter(
        (row) => row.villageKind === "invoice" && row.qboId && row.lastPushedHash !== VOIDED_HASH,
      )
      .map((row) => row.villageId);
    const voids =
      toVoid.length > 0
        ? await prisma.invoice.findMany({
            where: {
              providerProfileId: input.providerProfileId,
              id: { in: toVoid },
              status: "cancelled",
            },
            select: {
              id: true,
              invoiceNumber: true,
              customerName: true,
              totalCents: true,
              tipCents: true,
            },
          })
        : [];
    const invoices = rows.filter((row) => !isImportedRecord(row));
    const last = await loadLastEvents(ctx.connectionId, [
      ...invoices.map((row) => row.id),
      ...voids.map((row) => row.id),
    ]);
    const pass = new InvoicePass(ctx, input, invoices, voids, links, last);
    pass.nextAfter = rows.length === PAGE_SIZE ? (rows[rows.length - 1]?.id ?? null) : null;
    return pass;
  }

  /** The id the next page starts after; null once the last page is read. */
  private nextAfter: string | null = null;

  async run(): Promise<Done> {
    await this.resendUnsent();
    let page: InvoiceForSync[] = this.invoices;
    for (;;) {
      for (const invoice of page) {
        if ((await this.invoice(invoice)) === "more") return "more";
      }
      if (!this.nextAfter) break;
      const rows = await InvoicePass.page(this.input, this.nextAfter);
      this.nextAfter = rows.length === PAGE_SIZE ? (rows[rows.length - 1]?.id ?? null) : null;
      page = rows.filter((row) => !isImportedRecord(row));
      const last = await loadLastEvents(
        this.ctx.connectionId,
        page.map((row) => row.id),
      );
      for (const [k, v] of last) this.last.set(k, v);
    }
    for (const invoice of this.voids) {
      if ((await this.void(invoice)) === "more") return "more";
    }
    return "done";
  }

  // ─── Events ───────────────────────────────────────────────────────────────

  /** Sends each message in turn; false when comms didn't take one. */
  /**
   * Sends each message in turn and stops at the first comms didn't take.
   * Answers how many went, so a resolve that went before a hold that didn't
   * still counts (afterDelivery).
   */
  private async deliver(messages: readonly QuickBooksNeedsYouEvent[]): Promise<number> {
    let taken = 0;
    for (const message of messages) {
      if (!(await mirrorQuickBooksEvent(this.input.providerProfileId, message))) break;
      taken += 1;
    }
    return taken;
  }

  /**
   * One event, written once while it says the same thing, with the Needs You
   * change it calls for. That goes to comms first and the event records
   * whether it got there; one comms didn't take is sent again the next time
   * the same event comes round (or by resendUnsent).
   */
  private async note(
    kind: "invoice" | "invoice_payment",
    invoiceId: string,
    event: {
      linkId?: string | null;
      action: "create" | "update" | "void";
      status: "sent" | "waiting" | "failed" | "needs_owner";
      errorCode?: string | null;
      intuitTid?: string | null;
      message?: string | null;
    },
    needsYou: (previous: LastEvent | undefined) => QuickBooksNeedsYouEvent[] = () => [],
  ): Promise<{ written: boolean; previous: LastEvent | undefined }> {
    const k = key(kind, invoiceId);
    const previous = this.last.get(k);
    const errorCode = event.errorCode ?? null;
    if (
      event.status !== "sent" &&
      previous?.status === event.status &&
      previous.errorCode === errorCode &&
      (previous.action === undefined || previous.action === event.action)
    ) {
      if (previous.needsYouUnsent && previous.id) {
        const messages = needsYou(previous);
        const taken = messages.length > 0 ? await this.deliver(messages) : 0;
        if (taken > 0 && taken === messages.length) {
          await setNeedsYouUnsent([previous.id], false);
          previous.needsYouUnsent = false;
        }
        if (taken > 0) {
          await this.afterDelivery(
            kind,
            invoiceId,
            event.action,
            messages.slice(0, taken),
            previous,
          );
        }
      }
      return { written: false, previous };
    }
    const messages = needsYou(previous);
    const taken = messages.length > 0 ? await this.deliver(messages) : 0;
    const delivered = taken === messages.length;
    const id = await recordSyncEvent({
      connectionId: this.ctx.connectionId,
      villageKind: kind,
      villageId: invoiceId,
      ...event,
      needsYouUnsent: !delivered,
    });
    // The new event carries whatever the old one still owed comms.
    if (previous?.needsYouUnsent && previous.id) await setNeedsYouUnsent([previous.id], false);
    const written: LastEvent = {
      id: id ?? undefined,
      action: event.action,
      status: event.status,
      errorCode,
      needsYouUnsent: !delivered,
    };
    this.last.set(k, written);
    // Runs on what comms took, even when a later message didn't go: a resolve
    // that went still took the invoice off its other kind's item.
    if (taken > 0) {
      await this.afterDelivery(kind, invoiceId, event.action, messages.slice(0, taken), written);
    }
    return { written: true, previous };
  }

  /**
   * Comms keeps the invoice on its items by invoice id, not by kind, so two
   * things need care once a message has gone:
   * - A resolve takes the invoice off every item, its other kind's hold too
   *   (a payment that went clears the invoice's own hold, and the other way
   *   round). That hold is marked unsent, so its own path sends it again
   *   when it comes round: later this pass for the lowered-tip and
   *   invoice-then-payment orders, else the next pass.
   * - A hold that went while the invoice was being cancelled would stay on
   *   an item for a cancelled invoice: the cancel's resolve may have gone
   *   just before it. The status is read again after the send and, when the
   *   invoice is cancelled (or gone), a resolve follows. The cancel route
   *   writes the status before it reads the events, and this reads the
   *   status after the event is written, so one of the two always sees the
   *   other. A void hold is about a cancelled invoice by design, so it isn't
   *   checked.
   */
  private async afterDelivery(
    kind: "invoice" | "invoice_payment",
    invoiceId: string,
    action: "create" | "update" | "void",
    messages: readonly QuickBooksNeedsYouEvent[],
    event: LastEvent,
  ): Promise<void> {
    if (action === "void") return;
    if (messages.some((message) => message.kind === "resolved")) {
      await this.reopenOtherHold(kind, invoiceId);
    }
    if (!messages.some((message) => message.kind === "needs_owner")) return;
    const row = await prisma.invoice.findFirst({
      where: { id: invoiceId, providerProfileId: this.input.providerProfileId },
      select: { status: true },
    });
    if (row && row.status !== "cancelled") return;
    if ((await this.deliver([{ kind: "resolved", invoiceId }])) === 1) return;
    // resendUnsent resolves a hold on a cancelled invoice that comms still has.
    if (event.id) await setNeedsYouUnsent([event.id], true);
    event.needsYouUnsent = true;
  }

  /** The other kind's hold on this invoice, marked owed to comms again. */
  private async reopenOtherHold(
    kind: "invoice" | "invoice_payment",
    invoiceId: string,
  ): Promise<void> {
    const other = this.last.get(key(kind === "invoice" ? "invoice_payment" : "invoice", invoiceId));
    if (!other?.id || other.status === "sent" || other.needsYouUnsent) return;
    await setNeedsYouUnsent([other.id], true);
    other.needsYouUnsent = true;
  }

  private async sent(
    kind: "invoice" | "invoice_payment",
    invoiceId: string,
    linkId: string,
    action: "create" | "update" | "void",
  ): Promise<void> {
    // It went after a hold (or comms never heard it was resolved): comms
    // takes it off its Needs You item.
    await this.note(kind, invoiceId, { linkId, action, status: "sent" }, (previous) =>
      previous && (previous.status !== "sent" || previous.needsYouUnsent)
        ? [{ kind: "resolved", invoiceId }]
        : [],
    );
  }

  /** Holds the invoice for the owner: one event (written once) and its Needs You item. */
  private async hold(
    invoice: InvoiceRef,
    kind: "invoice" | "invoice_payment",
    cause: QuickBooksCause,
    causeKey: string,
    extras: {
      action?: "create" | "update" | "void";
      linkId?: string | null;
      name?: string | null;
      err?: QboApiError | null;
    } = {},
  ): Promise<void> {
    const failed = Boolean(extras.err);
    const item: QuickBooksNeedsYouEvent = {
      kind: "needs_owner",
      cause,
      causeKey,
      name: extras.name ?? null,
      detail: extras.err?.detail ?? null,
      invoice: {
        id: invoice.id,
        number: invoice.invoiceNumber,
        customerName: invoice.customerName,
        totalCents: collectedCents(invoice),
      },
      actionUrl: quickBooksSettingsUrl(),
    };
    await this.note(
      kind,
      invoice.id,
      {
        ...(extras.linkId ? { linkId: extras.linkId } : {}),
        action: extras.action ?? "create",
        status: failed ? "failed" : "needs_owner",
        errorCode: extras.err?.code ?? (failed ? String(extras.err?.status) : cause),
        intuitTid: extras.err?.intuitTid ?? null,
        message: extras.err ? (extras.err.detail ?? extras.err.message) : causeKey,
      },
      // A resolve comms never got goes first, so the old item lets go of it.
      (previous) => [
        ...(previous?.needsYouUnsent && previous.status === "sent"
          ? [{ kind: "resolved" as const, invoiceId: invoice.id }]
          : []),
        item,
      ],
    );
  }

  /**
   * Needs You changes comms didn't take, sent again: a resolve after an
   * invoice went, and a resolve for an invoice cancelled while held. A hold
   * on a live invoice (or a void QuickBooks refused) is sent again by its
   * own path below, which rebuilds the item, so it stays unsent here.
   *
   * Read in pages, oldest first, past the rows it leaves: a fixed window of
   * the oldest 100 would fill with held invoices waiting on the owner, and
   * newer resolves behind them would never go.
   */
  private async resendUnsent(): Promise<void> {
    let afterId: string | null = null;
    for (let page = 0; page < MAX_UNSENT_PAGES; page += 1) {
      const rows = await loadUnsentNeedsYou(this.ctx.connectionId, {
        take: UNSENT_PAGE,
        afterId,
      });
      if (rows.length === 0) return;
      if (!(await this.resendPage(rows))) return;
      if (rows.length < UNSENT_PAGE) return;
      afterId = rows[rows.length - 1]!.id;
    }
  }

  /** One page of resendUnsent; false once comms didn't take a message. */
  private async resendPage(rows: readonly UnsentEvent[]): Promise<boolean> {
    const invoiceIds = [...new Set(rows.map((row) => row.villageId))];
    const [newest, invoices] = await Promise.all([
      loadLastEvents(this.ctx.connectionId, invoiceIds),
      prisma.invoice.findMany({
        where: { providerProfileId: this.input.providerProfileId, id: { in: invoiceIds } },
        select: { id: true, status: true },
      }),
    ]);
    const statusOf = new Map(invoices.map((row) => [row.id, row.status]));
    const superseded: string[] = [];
    const toResolve = new Map<string, string[]>();
    for (const row of rows) {
      if (newest.get(key(row.villageKind, row.villageId))?.id !== row.id) {
        superseded.push(row.id);
        continue;
      }
      const status = statusOf.get(row.villageId);
      const cancelledWhileHeld =
        row.status !== "sent" && row.action !== "void" && (!status || status === "cancelled");
      if (row.status !== "sent" && !cancelledWhileHeld) continue;
      toResolve.set(row.villageId, [...(toResolve.get(row.villageId) ?? []), row.id]);
    }
    await setNeedsYouUnsent(superseded, false);
    for (const [invoiceId, eventIds] of toResolve) {
      // Comms didn't take one, so it's down: the rest stay unsent for the
      // next pass rather than one more failed call each this pass.
      if ((await this.deliver([{ kind: "resolved", invoiceId }])) === 0) return false;
      await setNeedsYouUnsent(eventIds, false);
      for (const kind of ["invoice", "invoice_payment"] as const) {
        const cached = this.last.get(key(kind, invoiceId));
        if (cached?.id && eventIds.includes(cached.id)) cached.needsYouUnsent = false;
      }
      const status = statusOf.get(invoiceId);
      if (!status || status === "cancelled") continue;
      // The resolve took the invoice off every item: a live hold of the
      // other kind is owed to comms again (see afterDelivery).
      const reopen = (["invoice", "invoice_payment"] as const).flatMap((kind) => {
        const event = newest.get(key(kind, invoiceId));
        return event?.id &&
          !eventIds.includes(event.id) &&
          event.status !== "sent" &&
          event.action !== "void" &&
          !event.needsYouUnsent
          ? [event.id]
          : [];
      });
      if (reopen.length === 0) continue;
      await setNeedsYouUnsent(reopen, true);
      for (const kind of ["invoice", "invoice_payment"] as const) {
        const cached = this.last.get(key(kind, invoiceId));
        if (cached?.id && reopen.includes(cached.id)) cached.needsYouUnsent = true;
      }
    }
    return true;
  }

  // ─── Invoices ─────────────────────────────────────────────────────────────

  /** The customer's QuickBooks id, or null after holding the invoice. */
  private async customerFor(invoice: InvoiceForSync): Promise<string | null | "wait"> {
    if (!invoice.customerId) {
      await this.hold(invoice, "invoice", "no_customer", `no_customer:${invoice.id}`);
      return null;
    }
    const link = this.links.get(key("customer", invoice.customerId));
    if (link?.qboId) return link.qboId;
    const customerEvent = this.ctx.lastEvents.get(key("customer", invoice.customerId));
    if (!link && customerEvent?.status === "needs_owner") {
      await this.hold(invoice, "invoice", "customer_pick", `customer_pick:${invoice.customerId}`, {
        name: invoice.customerName,
      });
      return null;
    }
    if (!link && customerEvent?.status === "failed") {
      await this.hold(
        invoice,
        "invoice",
        "customer_failed",
        `customer_failed:${invoice.customerId}`,
        {
          name: invoice.customerName,
        },
      );
      return null;
    }
    // Not sent yet (an owner's "Add as new" waiting, or the customer pass ran
    // out of room this time): it goes next pass, then the invoice follows.
    return "wait";
  }

  private itemFor = (type: LineItemType, referenceId: string | null): string | null => {
    const kind = ITEM_KIND[type];
    if (!kind || !referenceId) return null;
    return this.links.get(key(kind, referenceId))?.qboId ?? null;
  };

  private async ensure(which: "tip_item" | "discount_item"): Promise<Ensured> {
    const ensured =
      which === "tip_item"
        ? await ensureTipItem(this.ctx, this.lookups)
        : await ensureDiscountItem(this.ctx, this.lookups);
    if (ensured.state === "ok") {
      if (which === "tip_item") this.tipItemId = ensured.id;
      else this.discountItemId = ensured.id;
    }
    return ensured;
  }

  private async lines(invoice: InvoiceForSync) {
    const usCompany = await this.usCompany();
    for (let tries = 0; tries < 3; tries += 1) {
      const built = buildInvoiceLines(invoice, {
        itemFor: this.itemFor,
        otherServicesItemId: this.input.connection.otherServicesItemId,
        tipItemId: this.tipItemId,
        discountItemId: this.discountItemId,
        usCompany,
      });
      if (built.ok) return built;
      // The customer and item pass makes Other services; wait for it.
      if (built.waitingFor === "other_services_item") return "wait" as const;
      const ensured = await this.ensure(built.waitingFor);
      if (ensured.state === "more") return "more" as const;
      if (ensured.state === "failed") {
        const err = ensured.err instanceof QboApiError ? ensured.err : null;
        await this.hold(
          invoice,
          "invoice",
          "invoice_rejected",
          `invoice_rejected:${err?.code ?? "setup"}`,
          {
            err:
              err ?? new QboApiError("QuickBooks didn't take the Tip or Discounts item", 400, null),
          },
        );
        return "wait" as const;
      }
    }
    return "wait" as const;
  }

  /** After Intuit's 610 (something on it is turned off): find which, for the item's wording. */
  private async explain(
    invoice: InvoiceForSync,
    err: QboApiError,
    lines: Record<string, unknown>[],
    customerQboId: string,
    action: "create" | "update",
  ): Promise<void> {
    if (err.code === "610") {
      const itemIds = [
        ...new Set(
          lines
            .map(
              (line) =>
                (line.SalesItemLineDetail as { ItemRef?: { value?: string } } | undefined)?.ItemRef
                  ?.value,
            )
            .filter((id): id is string => Boolean(id)),
        ),
      ].slice(0, 5);
      for (const itemId of itemIds) {
        const state = await readQboActive(this.ctx.connectionId, "item", itemId);
        if (state && !state.active) {
          return this.hold(invoice, "invoice", "item_off", `item_off:${itemId}`, {
            action,
            name: state.name,
            err,
          });
        }
      }
      const customer = await readQboActive(this.ctx.connectionId, "customer", customerQboId);
      if (customer && !customer.active) {
        return this.hold(invoice, "invoice", "customer_off", `customer_off:${customerQboId}`, {
          action,
          name: customer.name ?? invoice.customerName,
          err,
        });
      }
    }
    return this.hold(
      invoice,
      "invoice",
      "invoice_rejected",
      `invoice_rejected:${err.code ?? err.status}`,
      {
        action,
        err,
      },
    );
  }

  private async invoice(invoice: InvoiceForSync): Promise<Done> {
    const customerQboId = await this.customerFor(invoice);
    if (customerQboId === null || customerQboId === "wait") return "done";
    const built = await this.lines(invoice);
    if (built === "more") return "more";
    if (built === "wait") return "done";

    const linkKey = key("invoice", invoice.id);
    let link = this.links.get(linkKey);
    // QuickBooks totals the lines itself. An invoice whose lines don't add up
    // to what Village billed would land with the wrong amount (and its
    // payment couldn't be applied in full), so it waits instead.
    if (built.totalCents !== collectedCents(invoice)) {
      await this.hold(invoice, "invoice", "invoice_rejected", "invoice_rejected:totals", {
        action: link?.qboId ? "update" : "create",
        err: new QboApiError(
          "The invoice lines don't add up to its total",
          400,
          null,
          "totals_mismatch",
        ),
      });
      return "done";
    }

    const fields = invoiceFields({
      invoice,
      customerQboId,
      lines: built.lines,
      timeZone: this.input.timeZone,
    });
    const hash = invoiceHash(fields);

    if (!link?.qboId) {
      if (!takeWrite(this.ctx)) return "more";
      await this.ctx.pace();
      const outcome = await createWithDocNumbers(this.ctx, invoice, fields);
      if (!outcome.ok) {
        await this.explain(invoice, outcome.err, built.lines, customerQboId, "create");
        return "done";
      }
      link = await this.saveLink(
        "invoice",
        invoice.id,
        "Invoice",
        outcome.saved,
        hash,
        outcome.saved.docNumber,
      );
      await this.sent("invoice", invoice.id, link.id, "create");
    } else if (link.lastPushedHash !== hash && link.lastPushedHash !== VOIDED_HASH) {
      // A lowered tip: the payment comes down first, so QuickBooks never
      // sees an invoice paid for more than it says. If QuickBooks won't take
      // the payment change, the invoice waits with it (one item, the payment's).
      if (this.paymentLowered(invoice)) {
        const first = await this.payment(invoice, customerQboId, link.qboId!, built.totalCents);
        if (first === "more") return "more";
        if (this.paymentLowered(invoice)) return "done";
      }
      if (!takeWrite(this.ctx)) return "more";
      await this.ctx.pace();
      const current = link;
      const outcome = await writeWithToken(
        this.ctx,
        "invoice",
        { qboId: current.qboId!, syncToken: current.syncToken },
        (syncToken) =>
          saveQboInvoice(
            this.ctx.connectionId,
            invoiceUpdateBody(fields, { qboId: current.qboId!, syncToken }),
          ),
      );
      if (!outcome.ok) {
        await this.explain(invoice, outcome.err, built.lines, customerQboId, "update");
        return "done";
      }
      link = await this.updateLink(current, outcome.saved, hash);
      await this.sent("invoice", invoice.id, link.id, "update");
    }

    if (invoice.status !== "paid" || !invoice.paidAt) return "done";
    return this.payment(invoice, customerQboId, link.qboId!, built.totalCents);
  }

  /** Paid, its payment already in QuickBooks, and Village now collects less than was sent. */
  private paymentLowered(invoice: InvoiceForSync): boolean {
    if (invoice.status !== "paid" || !invoice.paidAt) return false;
    const sent = this.links.get(key("invoice_payment", invoice.id));
    if (!sent?.qboId || sent.lastPushedAmountCents == null) return false;
    return collectedCents(invoice) < sent.lastPushedAmountCents;
  }

  private async payment(
    invoice: InvoiceForSync,
    customerQboId: string,
    invoiceQboId: string,
    invoiceTotalCents: number,
  ): Promise<Done> {
    const amount = collectedCents(invoice);
    if (amount <= 0) return "done";
    if (amount !== invoiceTotalCents) {
      // Never apply more or less than QuickBooks has on the invoice.
      await this.hold(invoice, "invoice_payment", "payment_rejected", "payment_rejected:totals", {
        err: new QboApiError(
          "The invoice lines don't add up to what was paid",
          400,
          null,
          "totals_mismatch",
        ),
      });
      return "done";
    }
    const method = paymentMethodOf(invoice);
    let paymentMethodId: string | null = null;
    if (method && method !== "other") {
      const ensured = await ensurePaymentMethod(
        this.ctx,
        this.lookups,
        this.paymentMethodIds,
        method,
      );
      if (ensured.state === "more") return "more";
      // A method QuickBooks wouldn't take never holds the payment: it goes without one.
      if (ensured.state === "ok") paymentMethodId = ensured.id;
    }
    const fields = paymentFields({
      invoice,
      customerQboId,
      invoiceQboId,
      amountCents: amount,
      paymentMethodId,
      timeZone: this.input.timeZone,
    });
    const hash = invoiceHash(fields);
    const link = this.links.get(key("invoice_payment", invoice.id));
    if (link?.qboId && link.lastPushedHash === hash) return "done";
    if (!takeWrite(this.ctx)) return "more";
    await this.ctx.pace();

    if (!link?.qboId) {
      // A rejection counts, so the next try's requestid is new (request-ids.ts).
      const ids = await loadRequestIds(this.ctx.connectionId, [
        this.ctx.connectionId,
        this.ctx.realmId,
        "payment",
        invoice.id,
      ]);
      let outcome: Outcome;
      try {
        outcome = {
          ok: true,
          saved: await saveQboPayment(this.ctx.connectionId, fields, ids.id()),
        };
      } catch (err) {
        if (!isPermanent(err)) throw err;
        await ids.rejected();
        outcome = { ok: false, err };
      }
      if (!outcome.ok) {
        await this.hold(
          invoice,
          "invoice_payment",
          "payment_rejected",
          `payment_rejected:${outcome.err.code ?? outcome.err.status}`,
          {
            err: outcome.err,
          },
        );
        return "done";
      }
      const saved = await this.saveLink(
        "invoice_payment",
        invoice.id,
        "Payment",
        outcome.saved,
        hash,
        null,
        amount,
      );
      await this.sent("invoice_payment", invoice.id, saved.id, "create");
      return "done";
    }

    const current = link;
    const outcome = await writeWithToken(
      this.ctx,
      "payment",
      { qboId: current.qboId!, syncToken: current.syncToken },
      (syncToken) =>
        saveQboPayment(
          this.ctx.connectionId,
          paymentUpdateBody(fields, { qboId: current.qboId!, syncToken }),
        ),
    );
    if (!outcome.ok) {
      await this.hold(
        invoice,
        "invoice_payment",
        "payment_rejected",
        `payment_rejected:${outcome.err.code ?? outcome.err.status}`,
        {
          action: "update",
          err: outcome.err,
        },
      );
      return "done";
    }
    const updated = await this.updateLink(current, outcome.saved, hash, amount);
    await this.sent("invoice_payment", invoice.id, updated.id, "update");
    return "done";
  }

  private async void(invoice: VoidRow): Promise<Done> {
    const link = this.links.get(key("invoice", invoice.id));
    if (!link?.qboId) return "done";
    if (!takeWrite(this.ctx)) return "more";
    await this.ctx.pace();
    const outcome = await writeWithToken(
      this.ctx,
      "invoice",
      { qboId: link.qboId, syncToken: link.syncToken },
      (syncToken) =>
        voidQboInvoice(this.ctx.connectionId, voidBody({ qboId: link.qboId!, syncToken })),
    );
    if (!outcome.ok) {
      // Held like a totals mismatch: one Needs You item (Intuit's words, often
      // a closed month), and the void is tried again each pass until it goes.
      await this.hold(
        invoice,
        "invoice",
        "invoice_rejected",
        `invoice_rejected:void:${outcome.err.code ?? outcome.err.status}`,
        { action: "void", linkId: link.id, err: outcome.err },
      );
      return "done";
    }
    await this.updateLink(link, outcome.saved, VOIDED_HASH);
    await this.sent("invoice", invoice.id, link.id, "void");
    return "done";
  }

  // ─── Links ────────────────────────────────────────────────────────────────

  private async saveLink(
    kind: "invoice" | "invoice_payment",
    invoiceId: string,
    qboType: "Invoice" | "Payment",
    saved: SavedTxn,
    hash: string,
    docNumber: string | null,
    amountCents?: number,
  ): Promise<Link> {
    const now = this.ctx.now();
    const data = {
      qboType,
      qboId: saved.id,
      qboName: docNumber?.slice(0, 500) ?? null,
      syncToken: saved.syncToken.slice(0, 32),
      matchMethod: "created" as const,
      lastPushedHash: hash,
      lastPushedAt: now,
      ...(amountCents === undefined ? {} : { lastPushedAmountCents: amountCents }),
    };
    const row = await prisma.quickBooksLink.upsert({
      where: {
        connectionId_realmId_villageKind_villageId: {
          connectionId: this.ctx.connectionId,
          realmId: this.ctx.realmId,
          villageKind: kind,
          villageId: invoiceId,
        },
      },
      create: {
        ...data,
        connectionId: this.ctx.connectionId,
        realmId: this.ctx.realmId,
        villageKind: kind,
        villageId: invoiceId,
      },
      update: data,
      select: LINK_SELECT,
    });
    this.links.set(key(kind, invoiceId), row);
    return row;
  }

  private async updateLink(
    link: Link,
    saved: SavedTxn,
    hash: string,
    amountCents?: number,
  ): Promise<Link> {
    const row = await prisma.quickBooksLink.update({
      where: { id: link.id },
      data: {
        syncToken: saved.syncToken.slice(0, 32),
        lastPushedHash: hash,
        lastPushedAt: this.ctx.now(),
        ...(amountCents === undefined ? {} : { lastPushedAmountCents: amountCents }),
      },
      select: LINK_SELECT,
    });
    this.links.set(key(link.villageKind, link.villageId), row);
    return row;
  }
}
