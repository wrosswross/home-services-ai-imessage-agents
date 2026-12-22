// The owner's yes to a pending quote/invoice send queues it,
// scoped to the right customer (incident 2026-09-11: Bryce's receipt went out
// on a turn about Remy while Remy's group was live).
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queue: vi.fn(), savePref: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationContext: { upsert: vi.fn().mockResolvedValue({}) },
    // The send question is the last thing Vinny asked (one outbound since the draft).
    message: { count: vi.fn().mockResolvedValue(1) },
  },
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  mergeCollectedFacts: vi.fn(),
  loadCollectedFacts: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/inbox/in-flight-customer-group", () => ({
  findInFlightCustomerGroup: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/gateway/deps", () => ({ gatewayDeps: {} }));
vi.mock("@/lib/sending/queue-document-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sending/queue-document-send")>()),
  queueDocumentSend: mocks.queue,
}));
vi.mock("@/lib/sending/auto-send-preference", () => ({ saveAutoSendDocuments: mocks.savePref }));

import { loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { DocumentLimitReachedError } from "@/lib/inbox/document-plan-limit";
import { findInFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";
import { tryExecutePendingDocumentSend } from "@/lib/inbox/pending-document-send";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

const ctx = { conversationId: "conv-1", tenantId: "tenant-A" } as Ctx;

const REMY_IN_FLIGHT = {
  conversationId: "remy-group",
  customerActorId: "remy-actor",
  customerFirstName: "Remy",
  customerDisplayName: "Remy",
  lastInboundAt: new Date("2026-09-11T16:31:00.000Z"),
};

const BRIAN_RECEIPT = {
  kind: "invoice" as const,
  token: "tok-inv",
  documentId: "inv-bryce",
  customerName: "Bryce Tran",
  createdAt: new Date().toISOString(),
};

const queued = (customerName: string, kind = "invoice", totalCents = 6000) => ({
  status: "queued",
  doc: { kind, id: "d", token: "tok", number: null, totalCents, customerName },
  sendAt: new Date(),
  channel: "sms",
});

beforeEach(() => {
  vi.mocked(findInFlightCustomerGroup).mockResolvedValue(null);
  mocks.queue.mockReset();
  mocks.savePref.mockReset();
});

describe("tryExecutePendingDocumentSend", () => {
  it("queues the quote on a yes and records a send_quote call", async () => {
    vi.mocked(loadCollectedFacts).mockResolvedValue({
      pending_document_send: { kind: "quote", token: "tok-q", documentId: "quote-1", customerName: "Karen", createdAt: new Date().toISOString() },
    });
    mocks.queue.mockResolvedValue(queued("Karen", "quote", 29900));

    const result = await tryExecutePendingDocumentSend(ctx, "yes send it");

    expect(mocks.queue).toHaveBeenCalledWith(expect.objectContaining({ kind: "quote", document: { id: "quote-1" } }));
    expect(result?.text).toBe("Sending Karen the $299 quote in a minute. Say cancel to stop it.");
    expect(result?.toolCalls[0]?.name).toBe("send_quote");
    expect(result?.toolCalls[0]?.result).toMatch(/^OK: /);
  });

  it("does not send Bryce's invoice on a longer 1pm confirm while Remy is in flight", async () => {
    vi.mocked(loadCollectedFacts).mockResolvedValue({ pending_document_send: BRIAN_RECEIPT });
    vi.mocked(findInFlightCustomerGroup).mockResolvedValue(REMY_IN_FLIGHT);

    expect(await tryExecutePendingDocumentSend(ctx, "Yes let's confirm 1pm. I can personally make that work")).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
  });

  it("does not send Bryce's invoice and clears when the message names Remy", async () => {
    vi.mocked(loadCollectedFacts).mockResolvedValue({ pending_document_send: BRIAN_RECEIPT });
    vi.mocked(findInFlightCustomerGroup).mockResolvedValue(REMY_IN_FLIGHT);

    expect(await tryExecutePendingDocumentSend(ctx, "Yes 1pm next wed pls text Remy now")).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(prisma.conversationContext.upsert).toHaveBeenCalled();
  });

  it("a bare yes, ok or thumbs-up sends", async () => {
    for (const yes of ["yes", "ok", "👍"]) {
      vi.mocked(loadCollectedFacts).mockResolvedValue({ pending_document_send: BRIAN_RECEIPT });
      mocks.queue.mockResolvedValue(queued("Bryce Tran"));
      const result = await tryExecutePendingDocumentSend(ctx, yes);
      expect(result?.toolCalls[0]?.name).toBe("send_invoice");
    }
    expect(mocks.queue).toHaveBeenCalledTimes(3);
  });

  it("thanks is not a yes", async () => {
    vi.mocked(loadCollectedFacts).mockResolvedValue({ pending_document_send: BRIAN_RECEIPT });
    expect(await tryExecutePendingDocumentSend(ctx, "thanks")).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
  });
});

describe("tryExecutePendingDocumentSend at the monthly limit", () => {
  it("tells the owner plainly and keeps the draft", async () => {
    vi.mocked(loadCollectedFacts).mockResolvedValue({
      pending_document_send: { kind: "quote", token: "tok-q", documentId: "quote-11", customerName: "Karen", createdAt: new Date().toISOString() },
    });
    mocks.queue.mockResolvedValue({
      status: "plan_limit",
      doc: { kind: "quote", id: "quote-11", token: "tok-q", number: null, totalCents: 29900, customerName: "Karen" },
      error: new DocumentLimitReachedError("quote", "quote-11", {
        allowed: false,
        used: 10,
        included: 10,
        resetsOn: "2026-12-01T00:00:00.000Z",
      }),
    });

    const result = await tryExecutePendingDocumentSend(ctx, "yes send it");

    expect(result?.text).toBe(
      "I saved Karen's quote as a draft but didn't send it: Free covers 10 quotes a month and you've used them. " +
        "It can go out on Dec 1 when they reset, or today on Lite, which has no limit. Want the link for Lite?",
    );
    expect(result?.toolCalls[0]?.result).toMatch(/^FAILED: NOT SENT/);
    expect(result?.toolCalls[0]?.result).toContain("Token: tok-q");
  });
});
