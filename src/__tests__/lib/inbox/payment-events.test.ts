import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory tables with real transaction semantics: a throw inside
// $transaction rolls every write back, as Postgres does.
type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
  events: [] as Row[],
  tasks: [] as Row[],
  taskEvents: [] as Row[],
  failTaskCreate: false,
  nextId: 1,
  // The advisory lock: a transaction that takes it holds it until it ends.
  lock: Promise.resolve() as Promise<void>,
  locks: 0,
  customer: { name: "Dana Fox", phone: "+14045550123" } as { name: string; phone: string } | null,
  customerThread: "conv-dana" as string | null,
}));

function metaKey(where: { metadata?: { path: string[]; equals: unknown } }, row: Row) {
  if (!where.metadata) return true;
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  return meta[where.metadata.path[0]!] === where.metadata.equals;
}

vi.mock("@/lib/prisma", () => {
  const tables = () => ({
    conversationEvent: {
      findFirst: async ({ where }: { where: { tenantId: string; metadata?: never } }) =>
        db.events.find((e) => e.tenantId === where.tenantId && metaKey(where, e)) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `ev-${db.nextId++}`, ...data };
        db.events.push(row);
        return { id: row.id };
      },
    },
    inboxTask: {
      findFirst: async ({
        where,
      }: {
        where: { id?: string; tenantId: string; kind?: string; metadata?: never };
      }) =>
        db.tasks.find((t) =>
          where.id
            ? t.id === where.id && t.tenantId === where.tenantId
            : t.kind === where.kind && metaKey(where, t),
        ) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (db.failTaskCreate) throw new Error("db blip");
        const row = { id: `task-${db.nextId++}`, ...data };
        db.tasks.push(row);
        return { id: row.id };
      },
    },
    inboxTaskEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        db.taskEvents.push({ id: `te-${db.nextId++}`, ...data });
        return {};
      },
    },
    conversation: { findFirst: async () => ({ id: "conv-owner" }) },
    $queryRaw: async () => (db.customer ? [db.customer] : []),
    $executeRaw: async () => 0,
  });
  const base = tables();
  return {
    prisma: {
      ...base,
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        let release: (() => void) | null = null;
        const tx = {
          ...base,
          $executeRaw: async () => {
            db.locks += 1;
            const held = db.lock;
            db.lock = new Promise<void>((r) => (release = r));
            await held;
            return 0;
          },
        };
        const snapshot = {
          events: [...db.events],
          tasks: [...db.tasks],
          taskEvents: [...db.taskEvents],
        };
        try {
          return await fn(tx);
        } catch (err) {
          db.events = snapshot.events;
          db.tasks = snapshot.tasks;
          db.taskEvents = snapshot.taskEvents;
          throw err;
        } finally {
          (release as (() => void) | null)?.();
        }
      },
    },
  };
});
vi.mock("@/lib/inbox/resolve-threads", () => ({
  resolveDocumentConversationIdByPhone: vi.fn(async (tenantId: string) =>
    tenantId === "tenant-A" ? db.customerThread : null,
  ),
}));

import { resolveDocumentConversationIdByPhone } from "@/lib/inbox/resolve-threads";
import { PaymentEventSchema, recordPaymentEvent } from "@/lib/inbox/payment-events";

const CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
const INVOICE_ID = "55555555-5555-4555-8555-555555555555";

const dispute = PaymentEventSchema.parse({
  kind: "disputed",
  idempotencyKey: "dispute:dp_1",
  customerId: CUSTOMER_ID,
  invoiceId: INVOICE_ID,
  summary: "Dana disputed $40.00 on invoice VLG-1. Answer it in Stripe.",
  amountCents: 4000,
});

beforeEach(() => {
  db.events = [];
  db.tasks = [];
  db.taskEvents = [];
  db.failTaskCreate = false;
  db.lock = Promise.resolve();
  db.locks = 0;
  db.customer = { name: "Dana Fox", phone: "+14045550123" };
  db.customerThread = "conv-dana";
  vi.mocked(resolveDocumentConversationIdByPhone).mockClear();
});

describe("recordPaymentEvent", () => {
  it("writes the event on the owner's thread, tied to the invoice for Activity", async () => {
    const result = await recordPaymentEvent("tenant-A", dispute);
    expect(result.status).toBe("recorded");
    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({
      tenantId: "tenant-A",
      conversationId: "conv-owner",
      kind: "status_change",
      summary: dispute.summary,
      metadata: {
        kind: "payment_disputed",
        paymentEventKey: "dispute:dp_1",
        villageCustomerId: CUSTOMER_ID,
        amountCents: 4000,
        invoiceId: INVOICE_ID,
        entityKind: "invoice",
        entityId: INVOICE_ID,
      },
    });
  });

  it("a dispute opens one Needs You task on the customer's provider-tenant thread, with its timeline row", async () => {
    await recordPaymentEvent("tenant-A", dispute);
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]).toMatchObject({
      tenantId: "tenant-A",
      kind: "payment_disputed",
      status: "open",
      title: "Dana Fox disputed a card payment",
      referencedConversationId: "conv-dana",
      sourceConversationEventId: db.events[0]!.id,
      metadata: { paymentEventKey: "dispute:dp_1", invoiceId: INVOICE_ID },
    });
    expect(db.taskEvents).toEqual([
      expect.objectContaining({ taskId: db.tasks[0]!.id, kind: "external_outcome" }),
    ]);
    // Looked up under the provider's own tenant, never the house tenant.
    expect(resolveDocumentConversationIdByPhone).toHaveBeenCalledWith("tenant-A", "+14045550123");
  });

  it("falls back to the owner's thread when the customer has no provider-tenant thread", async () => {
    db.customerThread = null;
    await recordPaymentEvent(
      "tenant-A",
      PaymentEventSchema.parse({ ...dispute, kind: "autopay_failed", idempotencyKey: "af:1" }),
    );
    expect(db.tasks[0]).toMatchObject({
      kind: "autopay_failed",
      title: "Card didn't go through for Dana Fox",
      referencedConversationId: "conv-owner",
    });
  });

  // The late-resume lookup failed, so Village can't tell whether the
  // card was charged. Same task kind (no migration), its own wording.
  it("an unconfirmed charge opens an autopay_failed task titled for that case", async () => {
    await recordPaymentEvent(
      "tenant-A",
      PaymentEventSchema.parse({
        ...dispute,
        kind: "autopay_unconfirmed",
        idempotencyKey: "autopay-lookup-failed:1",
        summary:
          "Village couldn't confirm with Stripe whether the card charge for invoice VLG-1 went through, so it didn't charge again. Check the payment in Stripe. If it went through, mark the invoice paid.",
      }),
    );
    expect(db.tasks[0]).toMatchObject({
      kind: "autopay_failed",
      title: "Couldn't confirm the card charge for Dana Fox",
    });
    expect(db.tasks[0]!.title).not.toMatch(/didn't go through/);
    expect(db.tasks[0]!.preview).toContain("Check the payment in Stripe");
  });

  it("a failed task write rolls the event back, so the retry creates both", async () => {
    db.failTaskCreate = true;
    await expect(recordPaymentEvent("tenant-A", dispute)).rejects.toThrow("db blip");
    expect(db.events).toEqual([]);
    expect(db.tasks).toEqual([]);

    db.failTaskCreate = false;
    expect((await recordPaymentEvent("tenant-A", dispute)).status).toBe("recorded");
    expect(db.events).toHaveLength(1);
    expect(db.tasks).toHaveLength(1);
  });

  it("a replay opens no second task, and recreates a task that went missing", async () => {
    await recordPaymentEvent("tenant-A", dispute);
    expect((await recordPaymentEvent("tenant-A", dispute)).status).toBe("duplicate");
    expect(db.events).toHaveLength(1);
    expect(db.tasks).toHaveLength(1);

    // An event written before this was transactional, whose task was lost.
    db.tasks = [];
    await recordPaymentEvent("tenant-A", dispute);
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]!.sourceConversationEventId).toBe(db.events[0]!.id);
  });

  it("two replays racing for a missing task take the event's lock and open one task", async () => {
    await recordPaymentEvent("tenant-A", dispute);
    db.tasks = [];
    db.taskEvents = [];
    db.locks = 0;

    const results = await Promise.all([
      recordPaymentEvent("tenant-A", dispute),
      recordPaymentEvent("tenant-A", dispute),
    ]);

    expect(results.map((r) => r.status)).toEqual(["duplicate", "duplicate"]);
    expect(db.locks).toBe(2);
    expect(db.tasks).toHaveLength(1);
    // The recreated task's first timeline row, written once through recordTaskEvent.
    expect(db.taskEvents).toEqual([
      expect.objectContaining({
        tenantId: "tenant-A",
        taskId: db.tasks[0]!.id,
        kind: "external_outcome",
        body: dispute.summary,
      }),
    ]);
  });

  it("Activity-only kinds open no task", async () => {
    await recordPaymentEvent(
      "tenant-A",
      PaymentEventSchema.parse({ ...dispute, kind: "autopay_turned_off", idempotencyKey: "off:1" }),
    );
    expect(db.events).toHaveLength(1);
    expect(db.tasks).toEqual([]);
  });

  it("rejects unknown kinds and missing ids", () => {
    expect(PaymentEventSchema.safeParse({ ...dispute, kind: "charged_twice" }).success).toBe(false);
    expect(PaymentEventSchema.safeParse({ ...dispute, customerId: "x" }).success).toBe(false);
  });
});

describe("payment task quick actions", () => {
  it("autopay_failed offers the pay-link reminder; a dispute is the owner's review", async () => {
    const { suggestedQuickActionForTask } = await import("@/lib/inbox/needs-you");
    expect(suggestedQuickActionForTask("autopay_failed")).toBe("send_reminder");
    expect(suggestedQuickActionForTask("payment_disputed")).toBe("custom");
  });

  it("an unconfirmed charge offers no pay-link reminder (the card may have been charged)", async () => {
    const { suggestedQuickActionForTask } = await import("@/lib/inbox/needs-you");
    expect(
      suggestedQuickActionForTask("autopay_failed", "Couldn't confirm the card charge for Dana Fox"),
    ).toBe("custom");
    expect(
      suggestedQuickActionForTask("autopay_failed", "Card didn't go through for Dana Fox"),
    ).toBe("send_reminder");
  });
});
