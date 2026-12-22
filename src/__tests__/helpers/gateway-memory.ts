// In-memory gateway store and permissive deps for tests of code that sends
// through the Customer Message Gateway. Rules still run; nothing is blocked
// unless a test says so, and transports are the real ones (so a test's
// channel mocks see the send).
import { randomUUID } from "node:crypto";

import type { CustomerSendRow, GatewayStore, NewCustomerSend } from "@/lib/gateway/store";
import type { GatewayDeps } from "@/lib/gateway/send-to-customer";

export function memoryStore(): GatewayStore & { rows: CustomerSendRow[] } {
  const rows: CustomerSendRow[] = [];
  let tick = 0;
  const live = (r: CustomerSendRow) => r.status === "sent" || r.status === "deferred";
  return {
    rows,
    create: async (input: NewCustomerSend) => {
      tick += 1;
      const row = {
        id: randomUUID(),
        conversationId: null,
        customerActorId: null,
        customerId: null,
        bookingId: null,
        reason: null,
        slot: null,
        subject: null,
        messageId: null,
        externalId: null,
        sendAt: null,
        heldUntil: null,
        automated: true,
        payload: {},
        ...input,
        createdAt: new Date(Date.UTC(2026, 0, 1) + tick),
        updatedAt: new Date(),
      } as CustomerSendRow;
      rows.push(row);
      return row;
    },
    update: async (id, data) => {
      const row = rows.find((r) => r.id === id)!;
      Object.assign(row, data);
      return row;
    },
    findById: async (id) => rows.find((r) => r.id === id) ?? null,
    findLive: async (tenantId, key) =>
      [...rows].reverse().find((r) => r.tenantId === tenantId && r.dedupeKey === key && live(r)) ?? null,
    findEarliestLive: async (tenantId, key) =>
      rows.find((r) => r.tenantId === tenantId && r.dedupeKey === key && live(r)) ?? null,
    countAutomated: async (tenantId, recipient) =>
      rows.filter(
        (r) =>
          r.tenantId === tenantId &&
          r.recipient === recipient &&
          r.automated &&
          r.kind !== "agent_reply" &&
          r.kind !== "on_my_way" &&
          live(r),
      ).length,
    findPending: async (tenantId, bookingId, kinds, recipient) =>
      rows.filter(
        (r) =>
          r.tenantId === tenantId &&
          r.bookingId === bookingId &&
          r.recipient === recipient &&
          kinds.includes(r.kind) &&
          r.status === "deferred",
      ),
    lastSentSlot: async (tenantId, bookingId, kinds, recipient) =>
      [...rows]
        .reverse()
        .find(
          (r) =>
            r.tenantId === tenantId &&
            r.bookingId === bookingId &&
            r.recipient === recipient &&
            kinds.includes(r.kind) &&
            r.status === "sent",
        )?.slot ?? null,
    findNewerNotice: async (row) =>
      rows.find(
        (r) =>
          r.id !== row.id &&
          r.tenantId === row.tenantId &&
          r.bookingId === row.bookingId &&
          r.recipient === row.recipient &&
          r.kind === row.kind &&
          live(r) &&
          r.createdAt.getTime() > row.createdAt.getTime(),
      ) ?? null,
    findRecentSlotNotices: async (tenantId, recipient, kinds) =>
      rows.filter(
        (r) => r.tenantId === tenantId && r.recipient === recipient && kinds.includes(r.kind) && live(r) && r.slot,
      ),
    findHeld: async (tenantId, recipient, now) =>
      rows.filter(
        (r) =>
          r.tenantId === tenantId &&
          (!recipient || r.recipient === recipient) &&
          r.status === "deferred" &&
          r.heldUntil !== null &&
          r.heldUntil.getTime() > now.getTime(),
      ),
    claimForDelivery: async (id) => {
      const row = rows.find((r) => r.id === id);
      if (!row || row.status !== "deferred" || row.reason === "sending") return false;
      row.reason = "sending";
      return true;
    },
    cancelIfWaiting: async (id, reason) => {
      const row = rows.find((r) => r.id === id);
      if (!row || row.status !== "deferred" || row.reason === "sending") return false;
      row.status = "cancelled";
      row.reason = reason;
      return true;
    },
  };
}

/**
 * Rules run but remember nothing between sends (no dedupe, cap, debounce
 * history), so tests in one file can't trip over each other's rows. The
 * owner's settings come from loadAndResolveSend when a test mocks it.
 */
export function passthroughGatewayDeps(): GatewayDeps & { store: ReturnType<typeof memoryStore> } {
  const store = memoryStore();
  const forgetful = {
    ...store,
    findLive: async () => null,
    findEarliestLive: async () => null,
    countAutomated: async () => 0,
    findPending: async () => [],
    lastSentSlot: async () => null,
    findRecentSlotNotices: async () => [],
    findNewerNotice: async () => null,
  };
  const deps = {
    store: forgetful,
    resolveSettings: async (input) => {
      try {
        const { loadAndResolveSend } = await import("@/lib/messaging/gate-customer-send");
        const decision = await loadAndResolveSend({
          tenantId: input.tenantId,
          messageType: input.messageType,
          customerId: input.customerId,
          bookingId: input.bookingId,
          now: input.now,
          customer: { phone: input.phone, email: input.email },
        });
        if (decision?.outcome === "block") return { outcome: "block", reason: decision.reason };
        if (decision?.outcome === "defer") return { outcome: "defer", sendAt: decision.sendAt, reason: decision.reason };
      } catch {
        // Not mocked in this test: the setting allows it.
      }
      return { outcome: "send" };
    },
    checkRecipient: async () => ({ ok: true }),
    // An empty window: never quiet.
    quietWindow: async () => ({ start: "00:00", end: "00:00", timezone: "UTC" }),
    // Time passes instantly in these tests: a deferred send goes right away,
    // so a test can still check what reached the channel.
    scheduleDelivery: async (sendId: string) => {
      const row = await forgetful.findById(sendId);
      if (!row) return;
      const { deliverRow } = await import("@/lib/gateway/send-to-customer");
      await deliverRow(row, deps);
    },
    transport: async (channel, input) => {
      const { sendEmailTransport, sendSmsTransport } = await import("@/lib/gateway/transport");
      return channel === "email" ? sendEmailTransport(input) : sendSmsTransport(input);
    },
    alertHeld: async () => undefined,
    now: () => new Date(),
  } as GatewayDeps & { store: ReturnType<typeof memoryStore> };
  return deps;
}

/** vi.mock("@/lib/gateway/deps", gatewayDepsModuleMock) */
export async function gatewayDepsModuleMock() {
  return { gatewayDeps: passthroughGatewayDeps(), GATEWAY_SEND_DUE_EVENT: "comms/gateway.send.due" };
}
