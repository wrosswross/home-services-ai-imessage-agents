// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  computeDueEvents,
  type DueInput,
  type DueInvoice,
  type DueLead,
  type DueReceipt,
} from "@/records/lib/meta/results/due-events";

const now = new Date("2026-12-10T12:00:00Z");
const day = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
const ID = "123456789012345";
const ID2 = "223456789012345";

const receipt = (over: Partial<DueReceipt> = {}): DueReceipt => ({
  leadgenId: ID,
  providerLeadId: "lead1",
  receivedAt: day(2),
  isTest: false,
  redactedAt: null,
  ...over,
});
const lead = (over: Partial<DueLead> = {}): DueLead => ({
  id: "lead1",
  customerId: "cust1",
  createdAt: day(2),
  bookedAt: null,
  outcome: null,
  ...over,
});
const invoice = (over: Partial<DueInvoice> = {}): DueInvoice => ({
  customerId: "cust1",
  status: "paid",
  paidAt: day(1),
  totalCents: 20000,
  refundedCents: 0,
  ...over,
});
const input = (over: Partial<DueInput> = {}): DueInput => ({
  receipts: [receipt()],
  leads: [lead()],
  invoices: [],
  logged: [],
  resultsSince: day(30),
  now,
  ...over,
});
const names = (i: DueInput) => computeDueEvents(i).map((e) => `${e.leadgenId}:${e.eventName}`);

describe("computeDueEvents", () => {
  it("sends Lead when the form arrived", () => {
    expect(computeDueEvents(input())).toEqual([
      { leadgenId: ID, eventName: "Lead", eventTime: day(2) },
    ]);
  });

  it("sends Schedule when booked and Purchase with the job's value, tips left out", () => {
    const events = computeDueEvents(
      input({ leads: [lead({ bookedAt: day(1.5) })], invoices: [invoice()] }),
    );
    expect(events.map((e) => e.eventName)).toEqual(["Lead", "Schedule", "Purchase"]);
    expect(events[2]).toMatchObject({ valueCents: 20000, currency: "USD", eventTime: day(1) });
  });

  it("nets a refund already made, and sends nothing for a full refund", () => {
    expect(
      computeDueEvents(input({ invoices: [invoice({ refundedCents: 5000 })] }))[1],
    ).toMatchObject({ eventName: "Purchase", valueCents: 15000 });
    expect(names(input({ invoices: [invoice({ refundedCents: 20000 })] }))).toEqual([`${ID}:Lead`]);
  });

  it("sends nothing new after a refund once Purchase went out", () => {
    const logged = [
      { leadgenId: ID, eventName: "Lead", status: "sent" },
      { leadgenId: ID, eventName: "Purchase", status: "sent" },
    ];
    expect(names(input({ logged, invoices: [invoice({ refundedCents: 20000 })] }))).toEqual([]);
  });

  it("never sends test leads, Not a lead, form-off leads or deleted data", () => {
    expect(names(input({ receipts: [receipt({ isTest: true })] }))).toEqual([]);
    expect(names(input({ leads: [lead({ outcome: "not_a_lead" })] }))).toEqual([]);
    expect(names(input({ receipts: [receipt({ providerLeadId: null })] }))).toEqual([]);
    expect(names(input({ receipts: [receipt({ redactedAt: day(1) })] }))).toEqual([]);
    expect(names(input({ receipts: [receipt({ leadgenId: "<test lead>" })] }))).toEqual([]);
  });

  it("sends each stage once", () => {
    const logged = [
      { leadgenId: ID, eventName: "Lead", status: "sent" },
      { leadgenId: ID, eventName: "Schedule", status: "failed" },
    ];
    expect(
      names(input({ logged, leads: [lead({ bookedAt: day(1) })], invoices: [invoice()] })),
    ).toEqual([`${ID}:Purchase`]);
  });

  it("skips anything older than Meta's 7 days, and stages after a Lead never sent", () => {
    const old = input({
      receipts: [receipt({ receivedAt: day(8) })],
      leads: [lead({ createdAt: day(8), bookedAt: day(1) })],
    });
    expect(names(old)).toEqual([]);
    const oldButSent = input({
      receipts: [receipt({ receivedAt: day(20) })],
      leads: [lead({ createdAt: day(20), bookedAt: day(1) })],
      logged: [{ leadgenId: ID, eventName: "Lead", status: "sent" }],
    });
    expect(names(oldButSent)).toEqual([`${ID}:Schedule`]);
  });

  it("sends nothing from before results were on", () => {
    expect(names(input({ resultsSince: day(1) }))).toEqual([]);
  });

  it("never dates a stage before its Lead", () => {
    const [, schedule] = computeDueEvents(input({ leads: [lead({ bookedAt: day(3) })] }));
    expect(schedule).toMatchObject({ eventName: "Schedule", eventTime: day(2) });
  });

  it("gives a repeat customer's payment to their latest lead", () => {
    const events = computeDueEvents(
      input({
        receipts: [
          receipt(),
          receipt({ leadgenId: ID2, providerLeadId: "lead2", receivedAt: day(1.5) }),
        ],
        leads: [lead(), lead({ id: "lead2", createdAt: day(1.5) })],
        invoices: [invoice({ paidAt: day(1) })],
      }),
    );
    expect(events.filter((e) => e.eventName === "Purchase").map((e) => e.leadgenId)).toEqual([ID2]);
  });

  it("uses the first collected invoice as the Purchase", () => {
    const events = computeDueEvents(
      input({
        invoices: [
          invoice({ paidAt: day(0.5), totalCents: 9000 }),
          invoice({ paidAt: day(1), totalCents: 4000 }),
        ],
      }),
    );
    expect(events.find((e) => e.eventName === "Purchase")).toMatchObject({ valueCents: 4000 });
  });

  it("does not send Schedule for a lead booked then closed", () => {
    expect(names(input({ leads: [lead({ bookedAt: day(1), outcome: "declined" })] }))).toEqual([
      `${ID}:Lead`,
    ]);
  });
});
