// @vitest-environment node

import { RetryAfterError } from "inngest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { run, connFind, send } = vi.hoisted(() => ({
  run: vi.fn(),
  connFind: vi.fn(),
  send: vi.fn(),
}));
vi.mock("@/records/lib/quickbooks/run-sync", () => ({ runQuickBooksSync: run }));
vi.mock("@/records/lib/prisma", () => ({ prisma: { quickBooksConnection: { findUnique: connFind } } }));
vi.mock("@/records/inngest/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/records/inngest/client")>();
  return { ...actual, inngest: Object.assign(actual.inngest, { send }) };
});

import { quickbooksSync } from "@/records/inngest/functions/quickbooks-sync";
import { QboThrottledError } from "@/records/lib/quickbooks/api";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";

type Handler = (ctx: {
  event: { data: { connectionId: string } };
  step: {
    run: (id: string, fn: () => Promise<unknown>) => Promise<unknown>;
    sendEvent: (id: string, payload: unknown) => Promise<void>;
  };
}) => Promise<unknown>;

const handler = (quickbooksSync as unknown as { fn: Handler }).fn;
const step = {
  run: vi.fn((_id: string, fn: () => Promise<unknown>) => fn()),
  sendEvent: vi.fn(async () => {}),
};
const event = { data: { connectionId: "conn1" } };

beforeEach(() => vi.clearAllMocks());

describe("quickbooks-sync function", () => {
  it("runs steps until done", async () => {
    run.mockResolvedValueOnce({ state: "more", writes: 25 }).mockResolvedValueOnce({
      state: "done",
      writes: 3,
    });
    expect(await handler({ event, step })).toEqual({ state: "done", writes: 3 });
    expect(run).toHaveBeenCalledWith("conn1", { maxWrites: 25 });
    expect(step.sendEvent).not.toHaveBeenCalled();
  });

  it("a big first sync carries on in a new run", async () => {
    run.mockResolvedValue({ state: "more", writes: 25 });
    await handler({ event, step });
    expect(run).toHaveBeenCalledTimes(20);
    expect(step.sendEvent).toHaveBeenCalledWith("continue", {
      name: "village/quickbooks.sync",
      data: { connectionId: "conn1", trigger: "continue" },
    });
  });

  it("Intuit's 429 waits as long as Intuit asks", async () => {
    run.mockRejectedValue(new QboThrottledError("tid", 7000));
    await expect(handler({ event, step })).rejects.toBeInstanceOf(RetryAfterError);
  });
});

describe("queueQuickBooksSync", () => {
  it("sends nothing before Start sending or while disconnected", async () => {
    connFind.mockResolvedValueOnce({ id: "conn1", status: "active", syncStartedAt: null });
    await queueQuickBooksSync("p1", "customer_edited");
    connFind.mockResolvedValueOnce({
      id: "conn1",
      status: "needs_reconnect",
      syncStartedAt: new Date(),
    });
    await queueQuickBooksSync("p1", "customer_edited");
    connFind.mockResolvedValueOnce(null);
    await queueQuickBooksSync("p1", "invoice_sent");
    expect(send).not.toHaveBeenCalled();
  });

  it("nudges a sending connection, and never throws", async () => {
    connFind.mockResolvedValueOnce({ id: "conn1", status: "active", syncStartedAt: new Date() });
    await queueQuickBooksSync("p1", "invoice_sent");
    expect(send).toHaveBeenCalledWith({
      name: "village/quickbooks.sync",
      data: { connectionId: "conn1", trigger: "invoice_sent" },
    });
    connFind.mockRejectedValueOnce(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(queueQuickBooksSync("p1", "start")).resolves.toBeUndefined();
  });
});
