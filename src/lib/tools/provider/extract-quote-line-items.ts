// extract_quote_line_items - reads a competitor estimate, handwritten scope,
// or screenshot and pulls out candidate line items for the provider to
// review. This never writes a quote itself; the provider must confirm the
// extracted items before the agent hands off to draft_quote.

import type Anthropic from "@anthropic-ai/sdk";
import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { callClaude, CLAUDE_SONNET } from "@/lib/claude";
import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { fetchAttachmentContentBlock } from "@/lib/tools/provider/attachment-content-block";

const EXTRACTION_TOOL_NAME = "record_extracted_line_items";

const ExtractedLineItemSchema = z.object({
  name: z.string().describe("Short description of the line item, e.g. 'Sod installation'"),
  quantity: z.number().positive().describe("Quantity for this line item. Default to 1 if not stated."),
  unitPriceCents: z.number().int().nonnegative().describe(
    "Price per unit in CENTS as an integer, e.g. $150 → 15000. Do NOT pass dollars.",
  ),
});

export const ExtractionResultSchema = z.object({
  lineItems: z.array(ExtractedLineItemSchema).describe(
    "Candidate line items found in the attachment. Empty array if none could be read.",
  ),
  customerHint: z.string().nullable().describe(
    "Customer name or job reference mentioned in the document, if any. Null if none found.",
  ),
});

type ExtractionResult = z.infer<typeof ExtractionResultSchema>;

const EXTRACTION_SYSTEM = `You are reading an attachment for a home services provider: a competitor's estimate, a handwritten scope of work, or a screenshot of pricing. Extract candidate quote line items.

For each line item, capture:
- name: short description of the work or material
- quantity: numeric quantity (default 1 if not stated)
- unitPriceCents: price per unit in cents as an integer (e.g. $150.00 is 15000)

Also note any customer name or job reference visible in the document, if present.

Call the ${EXTRACTION_TOOL_NAME} tool with your findings. If the attachment has no readable pricing information, call it with an empty lineItems array.`;

function buildExtractionTool(): Anthropic.Tool {
  return {
    name: EXTRACTION_TOOL_NAME,
    description: "Record the line items and customer hint extracted from the attachment.",
    input_schema: ExtractionResultSchema.toJSONSchema() as Anthropic.Tool["input_schema"],
  };
}

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function formatDraftSummary(result: ExtractionResult): string {
  const lines = [
    `Extracted ${result.lineItems.length} line item(s) from the attachment. This is a draft, please review.`,
  ];

  for (const item of result.lineItems) {
    const lineTotal = formatMoney(item.unitPriceCents * item.quantity);
    lines.push(`  - ${item.name} x ${item.quantity} at ${formatMoney(item.unitPriceCents)} each (${lineTotal})`);
  }

  if (result.customerHint) {
    lines.push(`Possible customer/job: ${result.customerHint}`);
  }

  lines.push(
    "Confirm or correct these details with the provider before drafting a quote. " +
    "Do not create or send a quote yet, use draft_quote only after the provider approves.",
  );

  return lines.join("\n");
}

export const extractQuoteLineItems = createTool({
  name: "extract_quote_line_items",
  description:
    "Read an uploaded photo or PDF (a competitor's estimate, a handwritten scope, or a pricing " +
    "screenshot) and extract candidate quote line items: name, quantity, and unit price. " +
    "Returns a DRAFT for the provider to review and confirm. Never creates or sends a quote " +
    "itself, use draft_quote afterward once the provider approves the line items.",
  parameters: z.object({
    attachmentUrl: z.string().url().describe(
      "URL from an [image: <url>] or [document: <url> (<mime>)] marker for the uploaded estimate, " +
      "scope, or screenshot.",
    ),
    notes: z.string().optional().describe(
      "Any extra context the provider gave about the attachment (e.g. 'this is Karen's quote').",
    ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const { attachmentUrl, notes } = input;

    const block = await fetchAttachmentContentBlock(attachmentUrl);
    if (!block) {
      return "I couldn't read that attachment. Can you resend the photo or PDF.";
    }

    const promptText = notes
      ? `Extract line items from this attachment. Provider notes: ${notes}`
      : "Extract line items from this attachment.";

    let toolInput: unknown;
    try {
      const result = await callClaude({
        model: CLAUDE_SONNET,
        system: EXTRACTION_SYSTEM,
        messages: [{
          role: "user",
          content: [block, { type: "text", text: promptText }] as never,
        }],
        tools: [buildExtractionTool()],
        toolChoice: { type: "tool", name: EXTRACTION_TOOL_NAME },
        ctx,
        purpose: "tool_arg_gen",
        maxTokens: 1024,
      });
      toolInput = result.toolUses[0]?.input;
    } catch (err) {
      logger.warn("extract_quote_line_items.claude_call_failed", { url: attachmentUrl, err: String(err) });
      return "I had trouble reading that attachment. Can you describe the line items instead.";
    }

    const parsed = ExtractionResultSchema.safeParse(toolInput);
    if (!parsed.success || parsed.data.lineItems.length === 0) {
      return "I couldn't find any line items in that attachment. What should be included in the quote.";
    }

    return formatDraftSummary(parsed.data);
  },
});
