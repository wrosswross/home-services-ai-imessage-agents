import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
  tasks: [] as Row[],
  events: [] as Row[],
  nextId: 1,
  language: "en" as "en" | "es" | "uk",
}));
const h = vi.hoisted(() => ({ recordTaskEvent: vi.fn() }));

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
    $executeRaw: async () => 0,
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

import { recordQuickBooksEvent } from "@/lib/inbox/quickbooks-events";
import {
  QuickBooksPayoutEventSchema,
  recordQuickBooksPayoutEvent,
} from "@/lib/inbox/quickbooks-payout-events";
import {
  QUICKBOOKS_PAYOUT_COPY,
  quickBooksPayoutTaskCopy,
} from "@/lib/quickbooks/quickbooks-payout-copy";

// Needs You items about Stripe payouts, one per cause.

const TENANT = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const PAYOUT_1 = "22222222-2222-4222-8222-222222222225";
const PAYOUT_2 = "22222222-2222-4222-8222-222222222227";
const INV_1064 = "11111111-1111-4111-8111-111111111064";

const needs = (over: Record<string, unknown> = {}) =>
  QuickBooksPayoutEventSchema.parse({
    kind: "payout_needs_owner",
    cause: "payout_not_itemized",
    causeKey: "payout_not_itemized",
    name: null,
    detail: null,
    payout: { id: PAYOUT_1, arrivalDate: "2026-11-25", amountCents: 100_573 },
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

describe("recordQuickBooksPayoutEvent", () => {
  it("opens one quickbooks_sync item for the payout, on the owner's thread", async () => {
    const result = await recordQuickBooksPayoutEvent(TENANT, needs());
    expect(result).toEqual({ status: "recorded", taskId: "task-2" });
    expect(db.tasks[0]).toMatchObject({
      kind: "quickbooks_sync",
      status: "open",
      title: "Add a Stripe payout in QuickBooks",
      preview:
        "The $1,005.73 payout on Nov 25 is instant or manual. Add it in QuickBooks as one deposit.",
      referencedConversationId: "conv-owner",
    });
    expect(db.tasks[0]!.metadata).toMatchObject({
      quickbooksCauseKey: "payout_not_itemized",
      invoices: [],
      payouts: [
        { id: PAYOUT_1, arrivalDate: "2026-11-25", amountCents: 100_573 },
      ],
    });
    expect(db.events[0]).toMatchObject({
      metadata: { entityKind: "stripe_payout", entityId: PAYOUT_1 },
    });
    expect(h.recordTaskEvent).toHaveBeenCalledTimes(1);
  });

  it("groups a second payout on the same cause, and ignores a replay", async () => {
    await recordQuickBooksPayoutEvent(TENANT, needs());
    await expect(
      recordQuickBooksPayoutEvent(TENANT, needs()),
    ).resolves.toMatchObject({
      status: "duplicate",
    });
    await recordQuickBooksPayoutEvent(
      TENANT,
      needs({
        payout: {
          id: PAYOUT_2,
          arrivalDate: "2026-11-27",
          amountCents: 46_755,
        },
      }),
    );
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]!.preview).toBe(
      "Payouts on Nov 25 and Nov 27 are instant or manual. Add each in QuickBooks as one deposit.",
    );
  });

  it("a payout whose deposit went leaves its item, which resolves when none are left", async () => {
    await recordQuickBooksPayoutEvent(
      TENANT,
      needs({
        cause: "deposit_rejected",
        causeKey: "deposit_rejected:6000",
        detail: "A closed period",
      }),
    );
    expect(db.tasks[0]!.preview).toBe(
      "The $1,005.73 payout on Nov 25. QuickBooks said: A closed period.",
    );
    await recordQuickBooksPayoutEvent(TENANT, {
      kind: "payout_resolved",
      payoutId: PAYOUT_1,
    });
    expect(db.tasks[0]).toMatchObject({ status: "resolved" });
  });

  it("never touches a payout item when an invoice goes, or an invoice item when a payout goes", async () => {
    await recordQuickBooksPayoutEvent(TENANT, needs());
    await recordQuickBooksEvent(TENANT, {
      kind: "resolved",
      invoiceId: INV_1064,
    });
    expect(db.tasks[0]).toMatchObject({ status: "open" });
  });

  it("shows a payout below $0 as what Stripe took, in the owner's language", () => {
    db.language = "es";
    const out = quickBooksPayoutTaskCopy({
      language: "es",
      cause: "payout_failed",
      name: null,
      detail: null,
      payouts: [
        { id: PAYOUT_1, arrivalDate: "2026-11-30", amountCents: -2_150 },
      ],
    });
    expect(out.preview).toContain("-$21.50");
    expect(out.preview).toMatch(/30/);
  });

  it("rejects a body that isn't a payout event", () => {
    expect(
      QuickBooksPayoutEventSchema.safeParse({
        kind: "payout_needs_owner",
        cause: "payout_not_itemized",
        causeKey: "x",
        payout: { id: "not-a-uuid", arrivalDate: "Nov 25", amountCents: 1 },
        actionUrl: "https://village.example.com/settings/quickbooks",
      }).success,
    ).toBe(false);
  });

  it("has every cause in en, es and uk, filled, with no em dashes or reply keywords", () => {
    for (const language of ["en", "es", "uk"] as const) {
      for (const cause of Object.keys(
        QUICKBOOKS_PAYOUT_COPY.en.cause,
      ) as (keyof typeof QUICKBOOKS_PAYOUT_COPY.en.cause)[]) {
        for (const payouts of [
          [{ id: PAYOUT_1, arrivalDate: "2026-11-25", amountCents: 100_573 }],
          [
            { id: PAYOUT_1, arrivalDate: "2026-11-25", amountCents: 100_573 },
            { id: PAYOUT_2, arrivalDate: "2026-11-27", amountCents: 46_755 },
          ],
        ]) {
          const out = quickBooksPayoutTaskCopy({
            language,
            cause,
            name: "Village fees",
            detail: "Something — was off",
            payouts,
          });
          const all = `${out.title} ${out.preview}`;
          expect(out.title.length, `${language} ${cause}`).toBeGreaterThan(0);
          expect(all).not.toMatch(/[–—]/);
          expect(all).not.toMatch(/\{\w+\}/);
          expect(all).not.toMatch(/\s[.,:]/);
          expect(all).not.toMatch(/\b(?:[Rr]eply|[Tt]ext)\s+[A-Z]{2,}\b/);
        }
      }
    }
  });
});
