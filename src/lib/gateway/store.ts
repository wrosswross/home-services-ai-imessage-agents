// comms.customer_sends reads and writes for the gateway. Kept behind one
// interface so the rules can be tested against an in-memory store.

import type { CustomerSend, GatewaySendKind, GatewaySendStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type CustomerSendRow = CustomerSend;

export type NewCustomerSend = Omit<
  Prisma.CustomerSendUncheckedCreateInput,
  "id" | "createdAt" | "updatedAt"
>;

export type GatewayStore = {
  create(row: NewCustomerSend): Promise<CustomerSendRow>;
  update(
    id: string,
    data: Partial<Pick<CustomerSendRow, "status" | "reason" | "messageId" | "externalId" | "sendAt">>,
  ): Promise<CustomerSendRow>;
  findById(id: string): Promise<CustomerSendRow | null>;
  /** Same dedupe key, still live (sent or waiting), since `since`. */
  findLive(tenantId: string, dedupeKey: string, since: Date): Promise<CustomerSendRow | null>;
  /** The first live row with this key since `since`: the one allowed to go (C3 race). */
  findEarliestLive(tenantId: string, dedupeKey: string, since: Date): Promise<CustomerSendRow | null>;
  /** Automated messages to this recipient that went out or are waiting, since `since`. */
  countAutomated(tenantId: string, recipient: string, since: Date): Promise<number>;
  /** Debounced notices for this booking and recipient still waiting to go. */
  findPending(
    tenantId: string,
    bookingId: string,
    kinds: GatewaySendKind[],
    recipient: string,
  ): Promise<CustomerSendRow[]>;
  /** The slot of the latest notice the customer actually got about this booking. */
  lastSentSlot(
    tenantId: string,
    bookingId: string,
    kinds: GatewaySendKind[],
    recipient: string,
  ): Promise<string | null>;
  /** Booking notices to this recipient since `since`, with their slots. */
  findRecentSlotNotices(
    tenantId: string,
    recipient: string,
    kinds: GatewaySendKind[],
    since: Date,
  ): Promise<CustomerSendRow[]>;
  /** A notice for the same booking, recipient and kind created after `row` and still live. */
  findNewerNotice(row: CustomerSendRow): Promise<CustomerSendRow | null>;
  /** Owner-held sends still inside their hold, for "stop". */
  findHeld(tenantId: string, recipient: string | null, now: Date): Promise<CustomerSendRow[]>;
  /**
   * Atomically take a waiting row for delivery. False when it was cancelled,
   * merged or already taken: the caller must not send it.
   */
  claimForDelivery(id: string): Promise<boolean>;
  /** Atomically cancel a row that is still waiting. False once delivery took it. */
  cancelIfWaiting(id: string, reason: string): Promise<boolean>;
};

const LIVE: GatewaySendStatus[] = ["sent", "deferred"];
/**
 * A row written just before its send ("sending") whose process died stays
 * "deferred" forever. After this long it no longer blocks a retry.
 */
export const STALE_SENDING_MS = 10 * 60 * 1000;

/** Live: went out, or waiting, but not a "sending" row abandoned by a crash. */
function liveWhere(now: Date = new Date()): Prisma.CustomerSendWhereInput {
  return {
    OR: [
      { status: "sent" },
      {
        status: "deferred",
        OR: [
          { reason: { not: "sending" } },
          { reason: null },
          { createdAt: { gte: new Date(now.getTime() - STALE_SENDING_MS) } },
        ],
      },
    ],
  };
}
const NOT_COUNTED: GatewaySendKind[] = ["agent_reply", "on_my_way"];

export const prismaGatewayStore: GatewayStore = {
  create: (row) => prisma.customerSend.create({ data: row }),
  update: (id, data) => prisma.customerSend.update({ where: { id }, data }),
  findById: (id) => prisma.customerSend.findUnique({ where: { id } }),
  findLive: (tenantId, dedupeKey, since) =>
    prisma.customerSend.findFirst({
      where: { tenantId, dedupeKey, createdAt: { gte: since }, ...liveWhere() },
      orderBy: { createdAt: "desc" },
    }),
  findEarliestLive: (tenantId, dedupeKey, since) =>
    prisma.customerSend.findFirst({
      where: { tenantId, dedupeKey, createdAt: { gte: since }, ...liveWhere() },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  countAutomated: (tenantId, recipient, since) =>
    prisma.customerSend.count({
      where: {
        tenantId,
        recipient,
        automated: true,
        kind: { notIn: NOT_COUNTED },
        status: { in: LIVE },
        createdAt: { gte: since },
      },
    }),
  findPending: (tenantId, bookingId, kinds, recipient) =>
    prisma.customerSend.findMany({
      where: { tenantId, bookingId, recipient, kind: { in: kinds }, status: "deferred" },
    }),
  lastSentSlot: async (tenantId, bookingId, kinds, recipient) => {
    const row = await prisma.customerSend.findFirst({
      where: { tenantId, bookingId, recipient, kind: { in: kinds }, status: "sent" },
      orderBy: { createdAt: "desc" },
      select: { slot: true },
    });
    return row?.slot ?? null;
  },
  findRecentSlotNotices: (tenantId, recipient, kinds, since) =>
    prisma.customerSend.findMany({
      where: {
        tenantId,
        recipient,
        kind: { in: kinds },
        status: { in: LIVE },
        slot: { not: null },
        createdAt: { gte: since },
      },
    }),
  findNewerNotice: (row) =>
    prisma.customerSend.findFirst({
      where: {
        tenantId: row.tenantId,
        bookingId: row.bookingId,
        recipient: row.recipient,
        kind: row.kind,
        status: { in: LIVE },
        createdAt: { gt: row.createdAt },
        id: { not: row.id },
      },
      select: { id: true },
    }) as Promise<CustomerSendRow | null>,
  findHeld: (tenantId, recipient, now) =>
    prisma.customerSend.findMany({
      where: {
        tenantId,
        ...(recipient ? { recipient } : {}),
        status: "deferred",
        heldUntil: { gt: now },
      },
    }),
  claimForDelivery: async (id) =>
    (
      await prisma.customerSend.updateMany({
        where: { id, status: "deferred", NOT: { reason: "sending" } },
        data: { reason: "sending" },
      })
    ).count === 1,
  cancelIfWaiting: async (id, reason) =>
    (
      await prisma.customerSend.updateMany({
        where: { id, status: "deferred", NOT: { reason: "sending" } },
        data: { status: "cancelled", reason },
      })
    ).count === 1,
};
