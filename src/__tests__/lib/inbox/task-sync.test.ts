import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirstTask = vi.hoisted(() => vi.fn());
const mockFindManyTaskEvents = vi.hoisted(() => vi.fn());
const mockUpdateTask = vi.hoisted(() => vi.fn());
const mockFindFirstActor = vi.hoisted(() => vi.fn());
const mockFindFirstConv = vi.hoisted(() => vi.fn());
const mockLoadCollectedFacts = vi.hoisted(() => vi.fn());
const mockMergeCollectedFacts = vi.hoisted(() => vi.fn());
const mockRecordTaskEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inboxTask: {
      findFirst: mockFindFirstTask,
      update: mockUpdateTask,
    },
    inboxTaskEvent: { findMany: mockFindManyTaskEvents },
    actor: { findFirst: mockFindFirstActor },
    conversation: { findFirst: mockFindFirstConv },
  },
}));

vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: mockLoadCollectedFacts,
  mergeCollectedFacts: mockMergeCollectedFacts,
}));

vi.mock("@/lib/inbox/task-events", () => ({
  clipEventSummary: (s: string, max: number) =>
    s.length > max ? `${s.slice(0, max)}…` : s,
  recordTaskEvent: mockRecordTaskEvent,
}));

import {
  findOpenInboxTaskForCustomer,
  resolveLinkedTaskId,
  syncProviderTurnToTask,
  hasRecentProviderSmsOnTask,
} from "@/lib/inbox/task-sync";

const TENANT = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const PROVIDER_CONV = "33333333-3333-4333-8333-333333333333";
const CUSTOMER_CONV = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
  mockRecordTaskEvent.mockResolvedValue(true);
});

describe("findOpenInboxTaskForCustomer", () => {
  it("returns the newest open task for a customer thread", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK, kind: "quote_request" });

    const task = await findOpenInboxTaskForCustomer(TENANT, CUSTOMER_CONV);
    expect(task).toEqual({ id: TASK, kind: "quote_request" });
    expect(mockFindFirstTask).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT,
          referencedConversationId: CUSTOMER_CONV,
          status: { in: ["open", "processing", "awaiting_outcome"] },
        }),
      }),
    );
  });
});

describe("resolveLinkedTaskId", () => {
  it("uses activeTaskId from collected facts when still open", async () => {
    mockLoadCollectedFacts.mockResolvedValueOnce({ activeTaskId: TASK });
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK });

    const id = await resolveLinkedTaskId(TENANT, PROVIDER_CONV);
    expect(id).toBe(TASK);
  });

  it("falls back to referencedConversationId and links the task", async () => {
    mockLoadCollectedFacts.mockResolvedValueOnce({
      referencedConversationId: CUSTOMER_CONV,
      customerActorId: "actor-1",
    });
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK, kind: "quote_request" });
    mockMergeCollectedFacts.mockResolvedValueOnce(undefined);

    const id = await resolveLinkedTaskId(TENANT, PROVIDER_CONV);
    expect(id).toBe(TASK);
    expect(mockMergeCollectedFacts).toHaveBeenCalledWith(PROVIDER_CONV, {
      activeTaskId: TASK,
    });
  });
});

describe("syncProviderTurnToTask", () => {
  it("records provider_request and village_reply for a linked SMS turn", async () => {
    mockLoadCollectedFacts.mockResolvedValueOnce({ activeTaskId: TASK });
    mockFindFirstTask
      .mockResolvedValueOnce({ id: TASK })
      .mockResolvedValueOnce({ metadata: {} });
    mockFindManyTaskEvents.mockResolvedValueOnce([]);

    await syncProviderTurnToTask({
      tenantId: TENANT,
      providerConversationId: PROVIDER_CONV,
      inboundBody: "$75 Sunday 1pm",
      inboundMessageSid: "SM123",
      outboundBody: "Draft ready. Send it?",
      outboundMessageId: "msg-out-1",
      toolCalls: [
        {
          id: "tu_relay_1",
          name: "relay_to_customer",
          input: {},
          result: 'Preview for Walter: "$75 Sunday 1pm". Send it?',
        },
      ],
    });

    expect(mockRecordTaskEvent).toHaveBeenCalledTimes(2);
    expect(mockRecordTaskEvent.mock.calls[0]![0].kind).toBe("provider_request");
    expect(mockRecordTaskEvent.mock.calls[0]![0].metadata).toMatchObject({
      source: "provider_sms",
      inboundMessageSid: "SM123",
    });
    expect(mockRecordTaskEvent.mock.calls[1]![0].kind).toBe("village_reply");
    expect(mockRecordTaskEvent.mock.calls[1]![0].body).toContain("[Actions]");
    expect(mockUpdateTask).toHaveBeenCalled();
  });

  it("extracts drafted quote artifacts for Needs You review cards", async () => {
    mockLoadCollectedFacts.mockResolvedValueOnce({ activeTaskId: TASK });
    mockFindFirstTask
      .mockResolvedValueOnce({ id: TASK })
      .mockResolvedValueOnce({ metadata: {} });

    await syncProviderTurnToTask({
      tenantId: TENANT,
      providerConversationId: PROVIDER_CONV,
      inboundBody: "draft a quote for Bryce",
      outboundBody: "Quote draft is ready.",
      toolCalls: [
        {
          id: "tu_quote_1",
          name: "draft_quote",
          input: {},
          result: [
            "Quote drafted (not sent).",
            "Customer: Bryce Tran",
            "Total: $140.00",
            "Link: https://village.example.com/quotes/tok-quote",
            "PDF: https://comms.test/api/documents/quote/tok-quote",
            "Token: tok-quote",
            "The provider can review, edit, and send it from the Inbox.",
          ].join("\n"),
        },
      ],
    });

    expect(mockUpdateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          metadata: expect.objectContaining({
            quoteCreated: {
              total: "$140.00",
              token: "tok-quote",
              publicUrl: "https://village.example.com/quotes/tok-quote",
              pdfUrl: "https://comms.test/api/documents/quote/tok-quote",
              summary: expect.stringContaining("Quote drafted"),
            },
          }),
        },
      }),
    );
  });

  it("extracts drafted invoice artifacts with public and PDF URLs", async () => {
    mockLoadCollectedFacts.mockResolvedValueOnce({ activeTaskId: TASK });
    mockFindFirstTask
      .mockResolvedValueOnce({ id: TASK })
      .mockResolvedValueOnce({ metadata: {} });

    await syncProviderTurnToTask({
      tenantId: TENANT,
      providerConversationId: PROVIDER_CONV,
      inboundBody: "draft an invoice for Bryce",
      outboundBody: "Invoice draft is ready.",
      toolCalls: [
        {
          id: "tu_inv_1",
          name: "draft_invoice",
          input: {},
          result: [
            "Invoice drafted (not sent).",
            "Customer: Bryce Tran",
            "Total: $200.00",
            "Link: https://village.example.com/invoices/tok-inv",
            "PDF: https://comms.test/api/documents/invoice/tok-inv",
            "Token: tok-inv",
            "The provider can review, edit, and send it from the Inbox.",
          ].join("\n"),
        },
      ],
    });

    expect(mockUpdateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          metadata: expect.objectContaining({
            invoiceCreated: {
              total: "$200.00",
              token: "tok-inv",
              publicUrl: "https://village.example.com/invoices/tok-inv",
              pdfUrl: "https://comms.test/api/documents/invoice/tok-inv",
              summary: expect.stringContaining("Invoice drafted"),
            },
          }),
        },
      }),
    );
  });

  it("skips duplicate sync for the same inbound SID", async () => {
    mockLoadCollectedFacts.mockResolvedValueOnce({ activeTaskId: TASK });
    mockFindFirstTask.mockResolvedValueOnce({ id: TASK });
    mockFindManyTaskEvents.mockResolvedValueOnce([
      { metadata: { inboundMessageSid: "SM123" } },
    ]);

    await syncProviderTurnToTask({
      tenantId: TENANT,
      providerConversationId: PROVIDER_CONV,
      inboundBody: "yeah send it",
      inboundMessageSid: "SM123",
      outboundBody: "Sent.",
    });

    expect(mockRecordTaskEvent).not.toHaveBeenCalled();
  });
});

describe("hasRecentProviderSmsOnTask", () => {
  it("returns true when provider SMS thread references the customer conv", async () => {
    const recent = new Date();
    mockFindFirstActor.mockResolvedValueOnce({ id: "prov-actor" });
    mockFindFirstConv.mockResolvedValueOnce({
      id: PROVIDER_CONV,
      lastInboundAt: recent,
    });
    mockLoadCollectedFacts.mockResolvedValueOnce({
      referencedConversationId: CUSTOMER_CONV,
    });

    const active = await hasRecentProviderSmsOnTask(TENANT, CUSTOMER_CONV, 24);
    expect(active).toBe(true);
  });

  it("returns false when provider thread is stale", async () => {
    mockFindFirstActor.mockResolvedValueOnce({ id: "prov-actor" });
    mockFindFirstConv.mockResolvedValueOnce({
      id: PROVIDER_CONV,
      lastInboundAt: new Date("2020-01-01"),
    });

    const active = await hasRecentProviderSmsOnTask(TENANT, CUSTOMER_CONV, 24);
    expect(active).toBe(false);
  });
});
