import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { requireCtx } from "@/lib/context";
import { env } from "@/lib/env";

export const webResearch = createTool({
  name: "web_research",
  description:
    "Research a home services question using Anthropic's built-in web search. " +
    "Use for pricing ranges, permit requirements, how-to guidance, or any factual " +
    "question a homeowner might have. Returns a concise, SMS-friendly summary.",
  parameters: z.object({
    query: z.string().describe("The research question to answer"),
  }),
  handler: async ({ query }, _opts) => {
    if (!env.ANTHROPIC_API_KEY) {
      return "[web research unavailable - ANTHROPIC_API_KEY not set]";
    }

    const ctx = requireCtx();

    try {
      const result = await callClaude({
        model: CLAUDE_HAIKU,
        system:
          "You are a research assistant for a home services platform. " +
          "Answer the question concisely using web search results. " +
          "Keep the answer under 3 sentences. Be factual and include relevant price ranges " +
          "or specifics when available. Always note that costs vary by location and situation.",
        messages: [{ role: "user", content: query }],
        tools: [{ type: "web_search_20250305" } as never],
        ctx,
        purpose: "classifier",
        maxTokens: 680,
      });

      const content = result.content;
      if (!content || content === "[no result]") {
        return (
          "I wasn't able to look that up right now. Based on general knowledge, " +
          "costs for home services vary widely by location, scope, and provider. " +
          "I'd recommend getting a few quotes from local pros to compare."
        );
      }
      return content;
    } catch {
      return (
        "I wasn't able to look that up right now. Based on general knowledge, " +
        "costs for home services vary widely by location, scope, and provider. " +
        "I'd recommend getting a few quotes from local pros to compare."
      );
    }
  },
});
