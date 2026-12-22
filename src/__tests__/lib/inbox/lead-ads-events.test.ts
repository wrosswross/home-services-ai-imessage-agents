import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
  tasks: [] as Row[],
  events: [] as Row[],
  nextId: 1,
}));
const h = vi.hoisted(() => ({
  notify: vi.fn(),
  inHours: vi.fn(),
  recordTaskEvent: vi.fn(),
}));

type Where = {
  id?: string;
  tenantId?: string;
  kind?: string;
  status?: { in: string[] };
  metadata?: { path: string[]; equals: unknown };
};

const JSON_NULL = vi.hoisted(() => ({ __jsonNull: true }));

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
    const want = where.metadata.equals;
    if (want === JSON_NULL ? value !== null : value !== want) return false;
  }
  return true;
}

vi.mock("@prisma/client", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const ns = actual.Prisma as Record<string, unknown>;
  return { ...actual, Prisma: { ...ns, JsonNull: JSON_NULL } };
});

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
        const row = { id: `task-${db.nextId++}`, ...data };
        db.tasks.push(row);
        return { id: row.id };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Where;
        data: Record<string, unknown>;
      }) => {
        const hit = db.tasks.filter((t) => matches(t, where));
        for (const t of hit) Object.assign(t, data);
        return { count: hit.length };
      },
    },
    $executeRaw: async () => 0,
  };
  return {
    prisma: {
      ...client,
      $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
    },
  };
});
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider: h.notify }));
vi.mock("@/lib/delivery/proactive-sms-budget", () => ({
  isWithinProactiveSendHours: h.inHours,
}));
vi.mock("@/lib/inbox/task-events", () => ({
  recordTaskEvent: h.recordTaskEvent,
}));
vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: async () => "en",
}));
vi.mock("@/lib/identity/tenant-provider-actor", () => ({
  findTenantProviderActor: async () => null,
}));
vi.mock("@/lib/inbox/ensure-provider-thread", () => ({
  ensureProviderThread: vi.fn(),
}));

import {
  findPendingLeadAdsTexts,
  LeadAdsEventSchema,
  recordLeadAdsEvent,
  sendPendingLeadAdsText,
} from "@/lib/inbox/lead-ads-events";

const TENANT = "prov1";
const stopped = {
  kind: "stopped" as const,
  idempotencyKey: "meta-stopped:conn1:2026-12-14T14:05:00.000Z",
  pageName: "Ridgeline Lawn & Wash",
  reason: "signed_out" as const,
  connectorName: "Sam Ortiz",
  connectorEmailed: true,
  stoppedAt: "2026-12-14T14:05:00.000Z",
  drawerUrl: "https://village.example.com/forms?metaConnect=open",
};

beforeEach(() => {
  db.tasks = [];
  db.events = [];
  vi.clearAllMocks();
  h.notify.mockResolvedValue({ ok: true });
  h.inHours.mockResolvedValue(true);
});

describe("recordLeadAdsEvent: stopped", () => {
  it("opens one lead_ads_disconnected item and sends one owner text", async () => {
    const out = await recordLeadAdsEvent(TENANT, stopped);
    expect(out).toMatchObject({ status: "recorded", texted: true });
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]).toMatchObject({
      kind: "lead_ads_disconnected",
      status: "open",
      title: "Meta lead ads stopped",
    });
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify.mock.calls[0]![0].message).toContain(
      "I emailed Sam a new link",
    );
  });

  it("a replay of the same stop opens nothing and texts nothing", async () => {
    await recordLeadAdsEvent(TENANT, stopped);
    const again = await recordLeadAdsEvent(TENANT, stopped);
    expect(again.status).toBe("duplicate");
    expect(db.tasks).toHaveLength(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it("at night the item opens now and the text waits for the sweeper's daytime run, once", async () => {
    h.inHours.mockResolvedValue(false);
    const out = await recordLeadAdsEvent(TENANT, stopped);
    expect(out).toMatchObject({ status: "recorded", texted: false });
    expect(h.notify).not.toHaveBeenCalled();
    const pending = await findPendingLeadAdsTexts(TENANT);
    expect(pending).toHaveLength(1);

    h.inHours.mockResolvedValue(true);
    expect(await sendPendingLeadAdsText(TENANT, pending[0]!)).toBe(true);
    expect(await sendPendingLeadAdsText(TENANT, pending[0]!)).toBe(false);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(await findPendingLeadAdsTexts(TENANT)).toHaveLength(0);
  });

  it("gives the text back to the sweeper when sending fails", async () => {
    h.notify.mockResolvedValueOnce({ ok: false, reason: "blooio" });
    await recordLeadAdsEvent(TENANT, stopped);
    expect(await findPendingLeadAdsTexts(TENANT)).toHaveLength(1);
  });
});

describe("recordLeadAdsEvent: reconnected, disconnected, form_box_unknown", () => {
  it("a reconnect closes the open item, with no text", async () => {
    await recordLeadAdsEvent(TENANT, stopped);
    h.notify.mockClear();
    const out = await recordLeadAdsEvent(TENANT, {
      kind: "reconnected",
      idempotencyKey: "meta-reconnected:conn1:x",
      pageName: "Ridgeline",
    });
    expect(out).toEqual({ status: "resolved", count: 1 });
    expect(db.tasks[0]!.status).toBe("resolved");
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("one lead_ads_form_check item per form, never a text", async () => {
    const event = {
      kind: "form_box_unknown" as const,
      idempotencyKey: "meta-box-unknown:conn1:f1",
      pageName: "Ridgeline",
      formName: "Fall cleanup",
      drawerUrl: "https://village.example.com/forms?metaConnect=open",
    };
    expect((await recordLeadAdsEvent(TENANT, event)).status).toBe("recorded");
    expect((await recordLeadAdsEvent(TENANT, event)).status).toBe("duplicate");
    expect(db.tasks).toHaveLength(1);
    expect(db.tasks[0]).toMatchObject({ kind: "lead_ads_form_check" });
    expect(h.notify).not.toHaveBeenCalled();
  });
});

describe("LeadAdsEventSchema", () => {
  it("takes only https links", () => {
    expect(
      LeadAdsEventSchema.safeParse({
        ...stopped,
        drawerUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(LeadAdsEventSchema.safeParse(stopped).success).toBe(true);
  });
});
