// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = {
  id: string;
  leadgenId: string;
  eventName: string;
  connectionId: string;
  datasetId: string;
  eventTime: Date;
  valueCents: number | null;
  currency: string | null;
  status: string;
  attempts: number;
  sentAt: Date | null;
  metaResponse: unknown;
  createdAt: Date;
};

const h = vi.hoisted(() => ({
  connection: null as Record<string, unknown> | null,
  rows: [] as Row[],
  receipts: [] as unknown[],
  redacted: [] as Array<{ leadgenId: string }>,
  leads: [] as unknown[],
  invoices: [] as unknown[],
  updateConnection: vi.fn(),
}));

const matches = (row: Row, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([k, v]) => {
    const value = (row as unknown as Record<string, unknown>)[k];
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const op = v as Record<string, unknown>;
      if ("in" in op) return (op.in as unknown[]).includes(value);
      if ("not" in op) return value !== op.not;
      if ("lt" in op) return (value as Date) < (op.lt as Date);
    }
    return value === v;
  });

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaPageConnection: {
      findUnique: vi.fn(async () => h.connection),
      update: h.updateConnection,
    },
    metaLeadReceipt: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.redactedAt ? h.redacted : h.receipts,
      ),
    },
    providerLead: { findMany: vi.fn(async () => h.leads) },
    invoice: { findMany: vi.fn(async () => h.invoices) },
    metaCapiEvent: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        h.rows.filter((r) => matches(r, where)),
      ),
      createMany: vi.fn(async ({ data }: { data: Array<Partial<Row>> }) => {
        let count = 0;
        for (const d of data) {
          if (h.rows.some((r) => r.leadgenId === d.leadgenId && r.eventName === d.eventName))
            continue;
          h.rows.push({
            id: `row${h.rows.length + 1}`,
            status: "pending",
            attempts: 0,
            sentAt: null,
            metaResponse: null,
            createdAt: new Date(),
            valueCents: null,
            currency: null,
            ...d,
          } as Row);
          count += 1;
        }
        return { count };
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = h.rows.filter((r) => matches(r, where));
          for (const r of hit) {
            for (const [k, v] of Object.entries(data)) {
              if (v && typeof v === "object" && "increment" in (v as object)) {
                const counts = r as unknown as Record<string, number>;
                counts[k] = (counts[k] ?? 0) + (v as { increment: number }).increment;
              } else (r as unknown as Record<string, unknown>)[k] = v;
            }
          }
          return { count: hit.length };
        },
      ),
    },
  },
}));

import { MetaResultsRetryError, runMetaResultsSync } from "@/records/lib/meta/results/send";

const now = new Date("2026-12-10T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
const ID = "123456789012345";
const ID2 = "223456789012345";
const PROVIDER = "11111111-1111-4111-8111-111111111111";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const fail = (status: number, code: number, subcode?: number) =>
  new Response(JSON.stringify({ error: { code, error_subcode: subcode, message: "nope" } }), {
    status,
  });

const sentBodies = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls.map(([url, init]) => ({
    url: String(url),
    params: new URLSearchParams(String((init as RequestInit).body)),
  }));

beforeEach(() => {
  vi.stubEnv("META_CAPI_ENABLED", "true");
  vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", PROVIDER);
  vi.stubEnv("META_CAPI_CRM_TEST_EVENT_CODE", "");
  h.connection = {
    id: "conn1",
    providerProfileId: PROVIDER,
    status: "active",
    sendResults: true,
    adsTokenCiphertext: "enc",
    datasetId: "987654321",
    datasetLookup: "found",
    datasetCheckedAt: ago(0.1),
    resultsSince: ago(30),
  };
  h.rows = [];
  h.redacted = [];
  h.receipts = [
    { leadgenId: ID, providerLeadId: "lead1", receivedAt: ago(2), isTest: false, redactedAt: null },
  ];
  h.leads = [
    { id: "lead1", customerId: "c1", createdAt: ago(2), bookedAt: ago(1.5), outcome: null },
  ];
  h.invoices = [
    {
      customerId: "c1",
      status: "paid",
      paidAt: ago(1),
      totalCents: 12000,
      // Purchase is the job's value, so the tip never reaches Meta.
      tipCents: 2500,
      refundedCents: 0,
    },
  ];
  h.updateConnection.mockReset();
});

const deps = (fetchImpl: ReturnType<typeof vi.fn>) => ({
  decrypt: () => "user-token",
  fetchImpl: fetchImpl as unknown as typeof fetch,
  testEventCode: null,
});

describe("runMetaResultsSync", () => {
  it("sends Lead, Schedule and Purchase once to the dataset with the ads token", async () => {
    const fetchImpl = vi.fn(async () => ok({ events_received: 3, fbtrace_id: "AbC" }));
    const first = await runMetaResultsSync("conn1", { now }, deps(fetchImpl));
    expect(first).toEqual({ status: "sent", sent: 3, failed: 0, datasetId: "987654321" });
    const [call] = sentBodies(fetchImpl);
    expect(call!.url).toBe("https://graph.facebook.com/v27.0/987654321/events");
    expect(call!.params.get("access_token")).toBe("user-token");
    expect(call!.params.get("partner_agent")).toBe("village");
    expect(call!.params.get("test_event_code")).toBeNull();
    const events = JSON.parse(call!.params.get("data")!) as Array<Record<string, unknown>>;
    expect(events.map((e) => e.event_name)).toEqual(["Lead", "Schedule", "Purchase"]);
    expect(events[2]!.custom_data).toMatchObject({ value: 120, currency: "USD" });
    expect(h.rows.every((r) => r.status === "sent" && r.sentAt)).toBe(true);
    expect(h.rows[0]!.metaResponse).toEqual({ eventsReceived: 3, fbtraceId: "AbC" });

    const again = await runMetaResultsSync("conn1", { now }, deps(fetchImpl));
    expect(again).toEqual({ status: "nothing_due", datasetId: "987654321" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does nothing while META_CAPI_ENABLED is off, or for a provider not on the list", async () => {
    const fetchImpl = vi.fn();
    vi.stubEnv("META_CAPI_ENABLED", "");
    expect(await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).toEqual({
      status: "skipped",
      reason: "off",
    });
    vi.stubEnv("META_CAPI_ENABLED", "true");
    vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", "");
    expect((await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).status).toBe("skipped");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(h.rows).toEqual([]);
  });

  it("does nothing when the owner switched results off", async () => {
    h.connection = { ...h.connection!, sendResults: false };
    const fetchImpl = vi.fn();
    expect(await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).toEqual({
      status: "skipped",
      reason: "results_off",
    });
  });

  it("starts from the first run after the flag turned on", async () => {
    h.connection = { ...h.connection!, resultsSince: null };
    const fetchImpl = vi.fn(async () => ok({ events_received: 0 }));
    expect((await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).status).toBe(
      "nothing_due",
    );
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ data: { resultsSince: new Date(now.getTime() - 3_600_000) } }),
    );
  });

  it("never sends what was still pending when the owner switched results off and back on", async () => {
    h.rows.push({
      id: "old1",
      leadgenId: ID2,
      eventName: "Lead",
      connectionId: "conn1",
      datasetId: "987654321",
      eventTime: ago(3),
      valueCents: null,
      currency: null,
      status: "pending",
      attempts: 1,
      sentAt: null,
      metaResponse: null,
      createdAt: ago(3),
    });
    // Switched back on half a day ago: only what happened since then goes.
    h.connection = { ...h.connection!, resultsSince: ago(0.5) };
    const fetchImpl = vi.fn(async () => ok({ events_received: 1 }));
    await runMetaResultsSync("conn1", { now }, deps(fetchImpl));
    expect(h.rows.find((r) => r.id === "old1")).toMatchObject({
      status: "failed",
      metaResponse: { reason: "before_results_on" },
    });
    const sentIds = sentBodies(fetchImpl).flatMap((c) =>
      (JSON.parse(c.params.get("data")!) as Array<{ user_data: { lead_id: string } }>).map(
        (e) => e.user_data.lead_id,
      ),
    );
    expect(sentIds).not.toContain(ID2);
  });

  it("adds Meta's test code when set", async () => {
    const fetchImpl = vi.fn(async () => ok({ events_received: 3 }));
    await runMetaResultsSync("conn1", { now }, { ...deps(fetchImpl), testEventCode: "TEST42" });
    expect(sentBodies(fetchImpl)[0]!.params.get("test_event_code")).toBe("TEST42");
  });

  it("retries later on throttling, leaving the rows pending", async () => {
    const fetchImpl = vi.fn(async () => fail(400, 17));
    await expect(runMetaResultsSync("conn1", { now }, deps(fetchImpl))).rejects.toBeInstanceOf(
      MetaResultsRetryError,
    );
    expect(h.rows.map((r) => r.status)).toEqual(["pending", "pending", "pending"]);
    const okFetch = vi.fn(async () => ok({ events_received: 3 }));
    expect(await runMetaResultsSync("conn1", { now }, deps(okFetch))).toMatchObject({
      status: "sent",
      sent: 3,
    });
  });

  it("splits a refused batch to fail only the bad event", async () => {
    h.receipts = [
      ...h.receipts,
      {
        leadgenId: ID2,
        providerLeadId: "lead2",
        receivedAt: ago(1),
        isTest: false,
        redactedAt: null,
      },
    ];
    h.leads = [
      { id: "lead1", customerId: "c1", createdAt: ago(2), bookedAt: null, outcome: null },
      { id: "lead2", customerId: "c2", createdAt: ago(1), bookedAt: null, outcome: null },
    ];
    h.invoices = [];
    const fetchImpl = vi.fn(async (_url: unknown, init: RequestInit) => {
      const data = new URLSearchParams(String(init.body)).get("data")!;
      return data.includes(ID2) ? fail(400, 100) : ok({ events_received: 1 });
    });
    expect(await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).toEqual({
      status: "sent",
      sent: 1,
      failed: 1,
      datasetId: "987654321",
    });
    expect(h.rows.find((r) => r.leadgenId === ID2)).toMatchObject({
      status: "failed",
      metaResponse: { code: 100, status: 400 },
    });
  });

  it("marks a pending event too old to send as failed instead of sending it", async () => {
    h.receipts = [];
    h.rows = [
      {
        id: "old",
        leadgenId: ID,
        eventName: "Lead",
        connectionId: "conn1",
        datasetId: "987654321",
        eventTime: ago(8),
        valueCents: null,
        currency: null,
        status: "pending",
        attempts: 3,
        sentAt: null,
        metaResponse: null,
        createdAt: ago(8),
      },
    ];
    const fetchImpl = vi.fn();
    expect((await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).status).toBe(
      "nothing_due",
    );
    expect(h.rows[0]).toMatchObject({ status: "failed", metaResponse: { reason: "too_old" } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never sends a pending event after the person's data was deleted", async () => {
    const fetchImpl = vi.fn(async () => fail(500, 2));
    await expect(runMetaResultsSync("conn1", { now }, deps(fetchImpl))).rejects.toBeInstanceOf(
      MetaResultsRetryError,
    );
    h.receipts = [];
    h.redacted = [{ leadgenId: ID }];
    const okFetch = vi.fn();
    expect((await runMetaResultsSync("conn1", { now }, deps(okFetch))).status).toBe("nothing_due");
    expect(okFetch).not.toHaveBeenCalled();
    expect(h.rows.every((r) => r.status === "failed")).toBe(true);
  });

  it("looks the dataset up again when Meta says it is gone", async () => {
    const fetchImpl = vi.fn(async () => fail(400, 100, 33));
    expect(await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).toEqual({
      status: "skipped",
      reason: "dataset_lost",
    });
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { datasetId: null, datasetName: null, datasetLookup: null, datasetCheckedAt: null },
      }),
    );
  });

  it("stops on a dead token", async () => {
    const fetchImpl = vi.fn(async () => fail(400, 190));
    expect(await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).toEqual({
      status: "skipped",
      reason: "token_invalid",
    });
  });

  it("waits for the owner's pick without asking Meta again the same day", async () => {
    h.connection = { ...h.connection!, datasetId: null, datasetLookup: "pick" };
    const fetchImpl = vi.fn();
    expect(await runMetaResultsSync("conn1", { now }, deps(fetchImpl))).toEqual({
      status: "skipped",
      reason: "no_dataset",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
