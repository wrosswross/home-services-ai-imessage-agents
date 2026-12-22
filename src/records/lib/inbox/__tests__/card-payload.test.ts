import { describe, expect, it } from "vitest";

import { CARD_KINDS, parseCardPayload, type CardPayload } from "@/records/lib/inbox/card-payload";

const VALID: Record<CardPayload["kind"], CardPayload> = {
  record: {
    v: 1,
    kind: "record",
    entity: "invoice",
    id: "inv-1",
    title: "INV-0027",
    number: "INV-0027",
    customerName: "Dana",
    status: "Sent",
    amountCents: 32500,
    facts: [{ label: "Due", value: "Dec 1" }],
    publicUrl: "https://village.example.com/i/abc",
    pdfUrl: null,
    quickReply: { label: "Ask about this", prompt: "Tell me about invoice INV-0027" },
  },
  list: {
    v: 1,
    kind: "list",
    entity: "invoice",
    title: "Open invoices",
    rows: [
      { ref: { entity: "invoice", id: "inv-1" }, title: "Dana", status: "Sent", amountCents: 100 },
      { title: "Sam" },
    ],
    totalCount: 12,
    seeAll: { screen: "invoices" },
  },
  metric: {
    v: 1,
    kind: "metric",
    label: "Revenue",
    periodLabel: "This month",
    value: 412000,
    unit: "cents",
    comparison: { value: 380000, periodLabel: "Last month" },
    open: { screen: "money" },
  },
  money: {
    v: 1,
    kind: "money",
    title: "Owed and paid",
    periodLabel: "This month",
    buckets: [
      { key: "owed", label: "Owed", amountCents: 45000, count: 3 },
      { key: "paid", label: "Paid", amountCents: 120000, count: 9 },
    ],
    open: { screen: "money" },
  },
  day: {
    v: 1,
    kind: "day",
    dateKey: "2026-11-25",
    dateLabel: "Today",
    timeZone: "America/New_York",
    stops: [
      {
        ref: { entity: "job", id: "b-1" },
        title: "Lawn mowing",
        startsAt: "2026-11-25T14:00:00.000Z",
        endsAt: "2026-11-25T15:00:00.000Z",
        addressLine: "12 Main St",
        status: "Scheduled",
      },
    ],
    open: { screen: "calendar" },
  },
  chart: {
    v: 1,
    kind: "chart",
    chartType: "column",
    title: "Revenue",
    unit: "cents",
    categories: ["Sep", "Oct"],
    series: [{ key: "rev", label: "Revenue", values: [100, 200] }],
  },
  funnel: {
    v: 1,
    kind: "funnel",
    label: "Leads",
    periodLabel: "November so far",
    leads: 22,
    booked: 7,
    bookRatePercent: 32,
    sources: [
      { label: "Instant quote", leads: 9, booked: 3, closed: 1 },
      { label: "Door knock", leads: 4, booked: 2, closed: 0 },
    ],
    open: { screen: "analytics_leads" },
    quickReply: { label: "Why did leads close?", prompt: "Why did leads close?" },
  },
  todo_list: {
    v: 1,
    kind: "todo_list",
    dateKey: "2026-11-25",
    dateLabel: "Wednesday",
    items: [{ key: "a", title: "Send invoice", source: "job", status: "open", amountCents: null }],
  },
  todo_focus: {
    v: 1,
    kind: "todo_focus",
    item: {
      key: "a",
      title: "Send invoice",
      source: "invoice",
      status: "open",
      amountCents: 5000,
      detail: "Sent Monday, not paid yet",
    },
    exits: [
      { kind: "defer", label: "Later today", prompt: "Remind me later today" },
      { kind: "dismiss", label: "Already paid", prompt: "Dana already paid" },
    ],
  },
  renewal: {
    v: 1,
    kind: "renewal",
    title: "2027 renewals",
    planCount: 29,
    totalCents: 3_593_000,
    rows: [
      { title: "Every 2 weeks", count: 12, oldPriceCents: 8500, newPriceCents: 8900 },
      { title: "Weekly", count: 5, oldPriceCents: 6500, newPriceCents: 6800 },
    ],
    note: "I left out Dana and Greg, who owe money. Want me to send the texts?",
    review: {
      priceMode: "raise",
      raisePercent: 5,
      holds: [{ agreementId: "a1", reason: "selling" }],
    },
    quickReply: { label: "Change prices", prompt: "Change the renewal prices" },
  },
};

describe("card contract v1", () => {
  it("covers every kind with a fixture", () => {
    expect(Object.keys(VALID).sort()).toEqual([...CARD_KINDS].sort());
  });

  it.each(CARD_KINDS)("parses a valid %s card unchanged", (kind) => {
    expect(parseCardPayload(VALID[kind])).toEqual(VALID[kind]);
  });

  it.each(CARD_KINDS)("rejects a %s card without v", (kind) => {
    const withoutVersion: Record<string, unknown> = { ...VALID[kind] };
    delete withoutVersion.v;
    expect(parseCardPayload(withoutVersion)).toBeNull();
  });

  it.each(CARD_KINDS)("rejects a %s card from a newer version", (kind) => {
    expect(parseCardPayload({ ...VALID[kind], v: 2 })).toBeNull();
  });

  it("rejects an unknown kind", () => {
    expect(parseCardPayload({ v: 1, kind: "carousel", items: [] })).toBeNull();
    expect(parseCardPayload(null)).toBeNull();
    expect(parseCardPayload("OK: created")).toBeNull();
  });

  it("rejects a dashboard href in place of a reference", () => {
    const record = { ...VALID.record, entity: "/dashboard/invoices/inv-1/edit" };
    expect(parseCardPayload(record)).toBeNull();
    const list = {
      ...VALID.list,
      rows: [{ ref: { href: "/dashboard/invoices" }, title: "Dana" }],
    };
    expect(parseCardPayload(list)).toBeNull();
  });

  it("rejects an unknown entity or screen", () => {
    expect(parseCardPayload({ ...VALID.record, entity: "expense" })).toBeNull();
    expect(parseCardPayload({ ...VALID.metric, open: { screen: "settings" } })).toBeNull();
  });

  it("rejects money as a fraction of a cent", () => {
    expect(parseCardPayload({ ...VALID.record, amountCents: 10.5 })).toBeNull();
  });

  it("caps record facts at four", () => {
    const facts = Array.from({ length: 5 }, (_, i) => ({ label: `L${i}`, value: "x" }));
    expect(parseCardPayload({ ...VALID.record, facts })).toBeNull();
  });

  it("rejects a list whose total is below its row count", () => {
    expect(parseCardPayload({ ...VALID.list, totalCount: 1 })).toBeNull();
  });

  it("rejects a money card with no buckets or more than four", () => {
    expect(parseCardPayload({ ...VALID.money, buckets: [] })).toBeNull();
    const bucket = { key: "k", label: "L", amountCents: 1 };
    expect(parseCardPayload({ ...VALID.money, buckets: Array(5).fill(bucket) })).toBeNull();
  });

  it("rejects day stops without an ISO time with offset", () => {
    const stops = [{ title: "Mow", startsAt: "2pm" }];
    expect(parseCardPayload({ ...VALID.day, stops })).toBeNull();
    expect(parseCardPayload({ ...VALID.day, dateKey: "Nov 25" })).toBeNull();
  });

  it("rejects a chart whose series do not match its categories", () => {
    const series = [{ key: "rev", label: "Revenue", values: [1] }];
    expect(parseCardPayload({ ...VALID.chart, series })).toBeNull();
    expect(parseCardPayload({ ...VALID.chart, categories: [], series: [] })).toBeNull();
  });

  it("rejects a to-do focus without one defer and one dismiss exit", () => {
    const exits = [
      { kind: "defer", label: "A", prompt: "a" },
      { kind: "defer", label: "B", prompt: "b" },
    ];
    expect(parseCardPayload({ ...VALID.todo_focus, exits })).toBeNull();
  });
});

describe("funnel card", () => {
  it("rejects more booked than leads, overall or for a source", () => {
    const base = VALID.funnel as Extract<CardPayload, { kind: "funnel" }>;
    expect(parseCardPayload({ ...base, booked: 23 })).toBeNull();
    expect(
      parseCardPayload({
        ...base,
        sources: [{ label: "Referral", leads: 1, booked: 1, closed: 1 }],
      }),
    ).toBeNull();
  });
});
