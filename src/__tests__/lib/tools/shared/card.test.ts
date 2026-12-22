import { afterEach, describe, expect, it, vi } from "vitest";

import { card } from "@/lib/tools/shared/card";
import {
  buildChartToolUi,
  buildDocumentToolUi,
  isToolChartUi,
  isToolTodoFocusUi,
  isToolTodoListUi,
  normalizeToolHandlerResult,
  toolResultWithUi,
} from "@/lib/tools/shared/tool-ui-output";

describe("card() builder", () => {
  afterEach(() => vi.restoreAllMocks());

  it("stamps v and kind on a valid card", () => {
    expect(
      card("metric", {
        label: "Revenue",
        periodLabel: "This month",
        value: 412000,
        unit: "cents",
        open: { screen: "money" },
      }),
    ).toEqual({
      v: 1,
      kind: "metric",
      label: "Revenue",
      periodLabel: "This month",
      value: 412000,
      unit: "cents",
      open: { screen: "money" },
    });
  });

  it("builds a record that links by reference", () => {
    const record = card("record", { entity: "customer", id: "c-1", title: "Dana" });
    expect(record).toEqual({ v: 1, kind: "record", entity: "customer", id: "c-1", title: "Dana" });
  });

  it("returns null and logs instead of emitting an invalid card", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const bad = card("money", { title: "Owed", buckets: [] });
    expect(bad).toBeNull();
    const line = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(line).toMatchObject({ level: "warn", message: "card.invalid", kind: "money" });
  });

  it("drops keys outside the contract, such as an href", () => {
    const record = card("record", {
      entity: "invoice",
      id: "inv-1",
      title: "INV-1",
      href: "/dashboard/invoices/inv-1/edit",
    } as never);
    expect(record).not.toHaveProperty("href");
  });
});

describe("tool-ui-output on the v1 contract", () => {
  afterEach(() => vi.restoreAllMocks());

  const chartBody = {
    chartType: "column" as const,
    title: "Revenue",
    unit: "cents" as const,
    categories: ["Sep", "Oct"],
    series: [{ key: "rev", label: "Revenue", values: [100, 200] }],
  };

  it("builds charts as v1 cards", () => {
    expect(buildChartToolUi(chartBody)).toEqual({ v: 1, kind: "chart", ...chartBody });
  });

  it("returns no chart when series do not match categories", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const chart = buildChartToolUi({
      ...chartBody,
      series: [{ key: "rev", label: "Revenue", values: [1] }],
    });
    expect(chart).toBeNull();
  });

  it("answers in text only when the card is null", () => {
    expect(normalizeToolHandlerResult(toolResultWithUi("No data.", null))).toEqual({
      text: "No data.",
    });
  });

  it("guards accept both v1 cards and pre-v1 shapes", () => {
    const chart = { kind: "chart", ...chartBody };
    expect(isToolChartUi(chart)).toBe(true);
    expect(isToolChartUi({ ...chart, v: 1 })).toBe(true);
    expect(isToolChartUi({ ...chart, v: 2 })).toBe(false);

    const list = { kind: "todo_list", dateKey: "2026-11-25", dateLabel: "Wed", items: [] };
    expect(isToolTodoListUi(list)).toBe(true);
    expect(isToolTodoListUi({ ...list, v: 1 })).toBe(true);

    const focus = {
      v: 1,
      kind: "todo_focus",
      item: {
        key: "a",
        title: "Send invoice",
        source: "invoice",
        status: "open",
        amountCents: null,
        detail: "Sent Monday",
      },
      exits: [
        { kind: "defer", label: "Later", prompt: "Later" },
        { kind: "dismiss", label: "Skip", prompt: "Skip" },
      ],
    };
    expect(isToolTodoFocusUi(focus)).toBe(true);
  });

  it("sends quote and invoice cards with ids and no dashboard route", () => {
    const ui = buildDocumentToolUi({
      entityKind: "quote",
      entityId: "q-1",
      customerName: "Sam",
      totalCents: 62500,
      number: "Q-12",
      publicUrl: "https://village.example.com/quotes/tok",
      pdfUrl: "https://comms.test/api/documents/quote/tok",
    });
    expect(ui).toMatchObject({ v: 1, kind: "record", entity: "quote", id: "q-1", status: "Draft" });
    expect(ui).not.toHaveProperty("href");
    expect(JSON.stringify(ui)).not.toContain("/dashboard");
  });
});
