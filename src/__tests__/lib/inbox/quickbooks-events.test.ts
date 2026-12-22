import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
  tasks: [] as Row[],
  events: [] as Row[],
  nextId: 1,
  language: "en" as "en" | "es" | "uk",
}));
const h = vi.hoisted(() => ({
  recordTaskEvent: vi.fn(),
  /** Runs when a cause's advisory lock is taken. */
  onLock: null as null | ((query: { values?: unknown[] }) => void),
}));

type Where = {
  id?: string;
  tenantId?: string;
  kind?: string;
  status?: { in: string[] };
  metadata?: { path: string[]; equals: unknown };
};

function matches(row: Row, where: Where): boolean {
  if (where.id && row.id !== where.id) return false;
  if (where.tenantId && row.tenantId !== where.tenantId) return false;
  if (where.kind && row.kind !== where.kind) return false;
  if (where.status && !where.status.in.includes(row.status as string))
    return false;
  if (where.metadata) {
    const value = ((row.metadata ?? {}) as Record<string, unknown>)[
      where.metadata.path[0]!
    ];
    if (value !== where.metadata.equals) return false;
  }
  return true;
}

vi.mock("@/lib/prisma", () => {
  const client = {
    conversation: { findFirst: async () => ({ id: "conv-owner" }) },
    conversationEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `ev-${db.nextId++}`, ...data };
        db.events.push(row);
        return { id: row.id };
      },
    },
    inboxTask: {
      findFirst: async ({ where }: { where: Where }) =>
        db.tasks.find((t) => matches(t, where)) ?? null,
      findMany: async ({ where }: { where: Where }) =>
        db.tasks.filter((t) => matches(t, where)),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `task-${db.nextId++}`, ...data } as Row;
        db.tasks.push(row);
        return { id: row.id };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = db.tasks.find((t) => t.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
    $executeRaw: async (query: { values?: unknown[] }) => {
      h.onLock?.(query);
      return 0;
    },
  };
  return {
    prisma: {
      ...client,
      $transaction: async (fn: (tx: typeof client) => unknown) => fn(client),
    },
  };
});
vi.mock("@/lib/inbox/task-events", () => ({
  recordTaskEvent: h.recordTaskEvent,
}));
vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: async () => db.language,
}));
vi.mock("@/lib/identity/tenant-provider-actor", () => ({
  findTenantProviderActor: async () => null,
}));
vi.mock("@/lib/inbox/ensure-provider-thread", () => ({
  ensureProviderThread: async () => null,
}));

import {
  QuickBooksEventSchema,
  recordQuickBooksEvent,
} from "@/lib/inbox/quickbooks-events";
import {
  QUICKBOOKS_COPY,
  quickBooksTaskCopy,
} from "@/lib/quickbooks/quickbooks-copy";

const TENANT = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const INV_1063 = "11111111-1111-4111-8111-111111111063";
const INV_1064 = "11111111-1111-4111-8111-111111111064";
const INV_1066 = "11111111-1111-4111-8111-111111111066";

const needs = (over: Record<string, unknown> = {}) =>
  QuickBooksEventSchema.parse({
    kind: "needs_owner",
    cause: "item_off",
    causeKey: "item_off:11",
    name: "Gutter cleaning",
    detail: null,
    invoice: {
      id: INV_1064,
      number: "VLG-1064",
      customerName: "Kevin Brooks",
      totalCents: 12_000,
    },
    actionUrl: "https://village.example.com/settings/quickbooks",
    ...over,
  });

beforeEach(() => {
  db.tasks = [];
  db.events = [];
  db.nextId = 1;
  db.language = "en";
  h.recordTaskEvent.mockReset();
});

describe("recordQuickBooksEvent", () => {
  it("opens one quickbooks_sync item per cause, on the owner's thread", async () => {
    const result = await recordQuickBooksEvent(TENANT, needs());
    expect(result).toEqual({ status: "recorded", taskId: "task-2" });
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]).toMatchObject({
      kind: "quickbooks_sync",
      status: "open",
      title: "Gutter cleaning is turned off in QuickBooks",
      preview:
        "Invoice VLG-1064 for Kevin Brooks ($120) can't go until it's turned back on.",
      referencedConversationId: "conv-owner",
    });
    expect(db.events[0]).toMatchObject({
      kind: "status_change",
      conversationId: "conv-owner",
    });
    expect(h.recordTaskEvent).toHaveBeenCalledTimes(1);
  });

  it("groups a second invoice on the same cause into the same item, and ignores a replay", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    const second = await recordQuickBooksEvent(
      TENANT,
      needs({
        invoice: {
          id: INV_1066,
          number: "VLG-1066",
          customerName: "Sam Ortiz",
          totalCents: 13_000,
        },
      }),
    );
    expect(second).toEqual({ status: "updated", taskId: "task-2" });
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]!.preview).toBe(
      "Invoices VLG-1064 and VLG-1066 can't go until it's turned back on.",
    );

    const replay = await recordQuickBooksEvent(TENANT, needs());
    expect(replay).toEqual({ status: "duplicate", taskId: "task-2" });
    expect(db.tasks).toHaveLength(1);
  });

  it("keeps different causes apart", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    await recordQuickBooksEvent(
      TENANT,
      needs({
        cause: "customer_pick",
        causeKey: "customer_pick:22222222-2222-4222-8222-222222222222",
        name: "Mike Chen",
        invoice: {
          id: INV_1063,
          number: "VLG-1063",
          customerName: "Mike Chen",
          totalCents: 9_500,
        },
      }),
    );
    expect(db.tasks.map((task) => task.title)).toEqual([
      "Gutter cleaning is turned off in QuickBooks",
      "Which Mike Chen?",
    ]);
    expect(db.tasks[1]!.preview).toBe(
      "Two customers in QuickBooks have this name. Invoice VLG-1063 for Mike Chen ($95) waits until you pick on the QuickBooks screen.",
    );
  });

  it("an invoice that went leaves its item, and the item resolves when none are left", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    await recordQuickBooksEvent(
      TENANT,
      needs({
        invoice: {
          id: INV_1066,
          number: "VLG-1066",
          customerName: "Sam Ortiz",
          totalCents: 13_000,
        },
      }),
    );
    await expect(
      recordQuickBooksEvent(TENANT, { kind: "resolved", invoiceId: INV_1064 }),
    ).resolves.toEqual({
      status: "resolved",
      count: 0,
    });
    expect(db.tasks[0]).toMatchObject({
      status: "open",
      preview:
        "Invoice VLG-1066 for Sam Ortiz ($130) can't go until it's turned back on.",
    });
    await expect(
      recordQuickBooksEvent(TENANT, { kind: "resolved", invoiceId: INV_1066 }),
    ).resolves.toEqual({
      status: "resolved",
      count: 1,
    });
    expect(db.tasks[0]!.status).toBe("resolved");

    // The same cause later is a new item.
    await recordQuickBooksEvent(TENANT, needs());
    expect(db.tasks.filter((task) => task.status === "open")).toHaveLength(1);
  });

  it("a payment that went leaves only payment items; the invoice's own hold stays", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    await recordQuickBooksEvent(
      TENANT,
      needs({
        cause: "payment_rejected",
        causeKey: "payment_rejected:6000",
        name: null,
        detail: "A business validation error has occurred",
      }),
    );
    await expect(
      recordQuickBooksEvent(TENANT, {
        kind: "resolved",
        invoiceId: INV_1064,
        part: "payment",
      }),
    ).resolves.toEqual({ status: "resolved", count: 1 });
    const byCause = (cause: string) =>
      db.tasks.find(
        (task) => (task.metadata as { cause?: string }).cause === cause,
      )!;
    expect(byCause("payment_rejected").status).toBe("resolved");
    expect(byCause("item_off").status).toBe("open");

    // The invoice going later clears its own.
    await expect(
      recordQuickBooksEvent(TENANT, {
        kind: "resolved",
        invoiceId: INV_1064,
        part: "invoice",
      }),
    ).resolves.toEqual({ status: "resolved", count: 1 });
    expect(byCause("item_off").status).toBe("resolved");
  });

  it("an invoice that went leaves a payment hold in place", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    await recordQuickBooksEvent(
      TENANT,
      needs({ cause: "payment_rejected", causeKey: "payment_rejected:6000" }),
    );
    await recordQuickBooksEvent(TENANT, {
      kind: "resolved",
      invoiceId: INV_1064,
      part: "invoice",
    });
    expect(db.tasks.map((task) => task.status)).toEqual(["resolved", "open"]);
  });

  it("a resolve with no part (a cancel or a void) clears both", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    await recordQuickBooksEvent(
      TENANT,
      needs({ cause: "payment_rejected", causeKey: "payment_rejected:6000" }),
    );
    await expect(
      recordQuickBooksEvent(TENANT, { kind: "resolved", invoiceId: INV_1064 }),
    ).resolves.toEqual({ status: "resolved", count: 2 });
  });

  it("a resolve re-reads the item under its cause's lock before writing", async () => {
    await recordQuickBooksEvent(TENANT, needs());
    const locks: string[] = [];
    h.onLock = (query) => {
      locks.push(String(query.values?.[0]));
      // Another invoice joins the item while the resolve waits for the lock.
      const task = db.tasks[0]!;
      const metadata = task.metadata as { invoices: unknown[] };
      if (metadata.invoices.length === 1) {
        task.metadata = {
          ...metadata,
          invoices: [
            ...metadata.invoices,
            {
              id: INV_1066,
              number: "VLG-1066",
              customerName: "Sam Ortiz",
              totalCents: 13_000,
            },
          ],
        };
      }
    };
    await recordQuickBooksEvent(TENANT, {
      kind: "resolved",
      invoiceId: INV_1064,
    });
    h.onLock = null;
    expect(locks).toEqual([`quickbooks-event:${TENANT}:item_off:11`]);
    expect(db.tasks[0]).toMatchObject({ status: "open" });
    expect(
      (db.tasks[0]!.metadata as { invoices: { id: string }[] }).invoices.map(
        (row) => row.id,
      ),
    ).toEqual([INV_1066]);
  });

  it("writes the item in the owner's language", async () => {
    db.language = "es";
    await recordQuickBooksEvent(TENANT, needs());
    expect(db.tasks[0]).toMatchObject({
      title: "Gutter cleaning está desactivado en QuickBooks",
      preview:
        "La factura VLG-1064 de Kevin Brooks ($120) no puede enviarse hasta que lo vuelvan a activar.",
    });
  });

  it("rejects a body that isn't a QuickBooks event", () => {
    expect(
      QuickBooksEventSchema.safeParse({ kind: "needs_owner", cause: "nope" })
        .success,
    ).toBe(false);
    expect(
      QuickBooksEventSchema.safeParse({ kind: "resolved", invoiceId: "x" })
        .success,
    ).toBe(false);
    expect(
      QuickBooksEventSchema.safeParse({
        kind: "resolved",
        invoiceId: INV_1064,
        part: "deposit",
      }).success,
    ).toBe(false);
  });
});

describe("QuickBooks copy", () => {
  it("quotes Intuit in one tidy line for the generic causes", () => {
    const copy = quickBooksTaskCopy({
      language: "en",
      cause: "invoice_rejected",
      name: null,
      detail: "Business Validation Error: The account period has closed",
      invoices: [
        {
          id: INV_1063,
          number: "VLG-1062",
          customerName: "Greg Lane",
          totalCents: 11_500,
        },
      ],
    });
    expect(copy).toEqual({
      title: "QuickBooks didn't take an invoice",
      preview:
        "Invoice VLG-1062 for Greg Lane ($115). QuickBooks said: Business Validation Error: The account period has closed.",
    });
  });

  it("has every cause in en, es and uk, with no em dashes or reply keywords", () => {
    for (const language of ["en", "es", "uk"] as const) {
      for (const cause of Object.keys(
        QUICKBOOKS_COPY.en.cause,
      ) as (keyof typeof QUICKBOOKS_COPY.en.cause)[]) {
        const out = quickBooksTaskCopy({
          language,
          cause,
          name: "Gutter cleaning",
          detail: "Something — was off",
          invoices: [
            {
              id: INV_1063,
              number: "VLG-1063",
              customerName: "Mike Chen",
              totalCents: 9_500,
            },
          ],
        });
        expect(out.title.length, `${language} ${cause}`).toBeGreaterThan(0);
        expect(`${out.title} ${out.preview}`).not.toMatch(/[–—]/);
        expect(`${out.title} ${out.preview}`).not.toMatch(/\{\w+\}/);
        expect(`${out.title} ${out.preview}`).not.toMatch(
          /\b(?:[Rr]eply|[Tt]ext)\s+[A-Z]{2,}\b/,
        );
      }
    }
  });
});
