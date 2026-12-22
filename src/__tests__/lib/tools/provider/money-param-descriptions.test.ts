// Guardrail test: every money parameter across the provider expense/quote/invoice
// tools must carry an explicit units hint (CENTS vs DOLLARS) with a worked example.
// This is what stops the LLM from passing e.g. amountDollars=8000 for an $80 expense.

import { describe, it, expect, vi } from "vitest";

import { stubBlooioClient } from "@/__tests__/helpers/blooio-client-mock";

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: vi.fn(),
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));
vi.mock("@/lib/channels/agentmail/resolve-attachment", () => ({
  resolveAttachmentUrl: vi.fn((url: string) => Promise.resolve(url)),
}));
vi.mock("@/lib/context", () => ({ requireCtx: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn(),
  lookupCustomer: vi.fn(),
  lookupCustomerFromCrm: vi.fn(),
  findExistingCustomerProfileId: vi.fn(),
  getNextActiveBooking: vi.fn(),
  getNextActiveBookingForCustomer: vi.fn(),
}));
vi.mock("@/lib/provider/public-write", () => ({
  createQuote: vi.fn(),
  createQuoteDraft: vi.fn(),
  createInvoice: vi.fn(),
  createInvoiceDraft: vi.fn(),
  addJobExpense: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: { APP_URL: "https://test.village.example.com" } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn() },
    channelEndpoint: { findFirst: vi.fn() },
    $queryRaw: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock("@/lib/inngest", () => ({ inngest: { send: vi.fn().mockResolvedValue(undefined) } }));
vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
  stubBlooioClient(importOriginal),
);
vi.mock("@/lib/inbox/send-document", () => ({
  deliverPdfToCustomerPhone: vi.fn(),
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({ sendOutboundEmail: vi.fn() }));
vi.mock("@/lib/documents/render-pdf", () => ({
  renderQuotePdfByToken: vi.fn(),
  renderInvoicePdfByToken: vi.fn(),
}));
vi.mock("@/lib/inbox/return-to-active-customer", () => ({
  finishSideCustomerTaskByName: vi.fn(),
}));
vi.mock("@/lib/inbox/conversation-customer-focus", () => ({
  isBarePronoun: vi.fn(() => false),
  isDeicticOnly: vi.fn(() => false),
}));

import { addJobExpense } from "@/lib/tools/provider/add-job-expense";
import { allocateExpenseAcrossJobs } from "@/lib/tools/provider/allocate-expense-across-jobs";
import { draftQuote } from "@/lib/tools/provider/draft-quote";
import { draftInvoice } from "@/lib/tools/provider/draft-invoice";
import { ExtractionResultSchema } from "@/lib/tools/provider/extract-quote-line-items";

type JsonSchemaObject = {
  properties?: Record<string, JsonSchemaField>;
};
type JsonSchemaField = {
  description?: string;
  items?: JsonSchemaObject;
};
type ZodWithJsonSchema = { toJSONSchema: () => JsonSchemaObject };

function paramSchema(tool: unknown): JsonSchemaObject {
  const params = (tool as { parameters: ZodWithJsonSchema }).parameters;
  return params.toJSONSchema();
}

describe("money parameter unit-hint descriptions", () => {
  it("add_job_expense.amountDollars documents DOLLARS with a worked example", () => {
    const schema = paramSchema(addJobExpense);
    const description = schema.properties?.amountDollars?.description ?? "";
    expect(description).toContain("DOLLARS");
    expect(description).toContain("$45.99 → 45.99");
    expect(description).toContain("Do NOT pass cents");
  });

  it("allocate_expense_across_jobs.amountCents documents CENTS with a worked example", () => {
    const schema = paramSchema(allocateExpenseAcrossJobs);
    const description = schema.properties?.amountCents?.description ?? "";
    expect(description).toContain("CENTS");
    expect(description).toContain("$150 → 15000");
    expect(description).toContain("Do NOT pass dollars");
  });

  it("draft_quote.lineItems[].unitPriceCents documents CENTS with a worked example", () => {
    const schema = paramSchema(draftQuote);
    const description =
      schema.properties?.lineItems?.items?.properties?.unitPriceCents?.description ?? "";
    expect(description).toContain("CENTS");
    expect(description).toContain("$150 → 15000");
    expect(description).toContain("Do NOT pass dollars");
  });

  it("draft_invoice.lineItems[].unitPriceCents documents CENTS with a worked example", () => {
    const schema = paramSchema(draftInvoice);
    const description =
      schema.properties?.lineItems?.items?.properties?.unitPriceCents?.description ?? "";
    expect(description).toContain("CENTS");
    expect(description).toContain("$150 → 15000");
    expect(description).toContain("Do NOT pass dollars");
  });

  it("extract_quote_line_items' extraction schema lineItems[].unitPriceCents documents CENTS with a worked example", () => {
    // The money field lives on the internal forced tool_use extraction schema
    // (record_extracted_line_items), not on the tool's own `parameters`
    // (attachmentUrl/notes only), so we inspect it directly.
    const jsonSchema = paramSchema({ parameters: ExtractionResultSchema });
    const description =
      jsonSchema.properties?.lineItems?.items?.properties?.unitPriceCents?.description ?? "";
    expect(description).toContain("CENTS");
    expect(description).toContain("$150 → 15000");
    expect(description).toContain("Do NOT pass dollars");
  });
});
