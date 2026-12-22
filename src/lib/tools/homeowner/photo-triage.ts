import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { resolveAttachmentUrl } from "@/lib/channels/agentmail/resolve-attachment";
import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export type PhotoTriageResult = {
  description: string;
  category: "plumbing" | "electrical" | "hvac" | "roofing" | "general" | "other";
  urgency: "urgent" | "routine" | "cosmetic";
  safetyFlags: string[];
};

const SAFE_FALLBACK: PhotoTriageResult = {
  description: "",
  category: "general",
  urgency: "routine",
  safetyFlags: [],
};

const TRIAGE_SYSTEM = `You are a home services triage assistant. Return JSON only - no markdown, no explanation.
Given the image, identify:
- "description": one short plain-language sentence describing what is visibly in the photo (e.g. "a wood privacy fence with several broken and leaning pickets", "a tiled shower with cracked grout and mildew near the drain"). Describe only what you can actually see. If the image is too blurry or dark to make out, set this to an empty string "".
- "category": one of: plumbing | electrical | hvac | roofing | general | other
- "urgency": one of: urgent | routine | cosmetic
- "safetyFlags": array of strings describing any safety issues (e.g. "water near electrical panel", "structural cracking", "gas meter proximity")

DO NOT diagnose the fault, estimate repair cost, or recommend specific contractors.
Example output: {"description":"a concrete driveway with heavy dark algae staining","category":"general","urgency":"routine","safetyFlags":[]}`;

// Sonnet sometimes wraps JSON in a markdown code fence (```json ... ```)
// despite the "JSON only" instruction. Strip the fence so JSON.parse succeeds
// and we keep the real description instead of falling back to a blank one.
function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) return fenced[1].trim();
  return trimmed;
}

export const photoTriage = createTool({
  name: "photo_triage",
  description:
    "Analyse an attached photo to identify the likely trade category, urgency level, " +
    "and any safety flags. Does NOT diagnose faults or estimate costs. " +
    "If no messageAttachmentId is provided, analyses the most recent image in the conversation.",
  parameters: z.object({
    messageAttachmentId: z
      .string()
      .optional()
      .describe("ID of the MessageAttachment to analyse. Omit to use the latest image in the conversation."),
  }),
  handler: async ({ messageAttachmentId }, _opts): Promise<PhotoTriageResult> => {
    const ctx = requireCtx();

    let attachment: { storageUrl: string; mimeType: string } | null = null;

    if (messageAttachmentId) {
      // The id comes from the model, so it is untrusted: only resolve photos
      // that belong to this tenant's conversations. A provider may point at a
      // photo from one of their customer threads, so scope by tenant rather
      // than by this conversation alone.
      attachment = await prisma.messageAttachment.findFirst({
        where: {
          id: messageAttachmentId,
          message: { conversation: { tenantId: ctx.tenantId } },
        },
        select: { storageUrl: true, mimeType: true },
      });
    } else {
      // Auto-detect: find the most recent image attachment in this conversation.
      const recent = await prisma.messageAttachment.findFirst({
        where: {
          message: {
            conversationId: ctx.conversationId,
            direction: "inbound",
          },
          mimeType: { startsWith: "image/" },
        },
        orderBy: { createdAt: "desc" },
        select: { storageUrl: true, mimeType: true },
      });
      attachment = recent;
    }

    if (!attachment) {
      logger.warn("photo_triage.attachment_not_found", { messageAttachmentId });
      return { ...SAFE_FALLBACK, description: "The photo was unclear." };
    }

    let imageData: string;
    let mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";

    try {
      const url = await resolveAttachmentUrl(attachment.storageUrl);
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buffer = await resp.arrayBuffer();
      imageData = Buffer.from(buffer).toString("base64");
      // Normalise mime type; default to jpeg if unknown.
      const mt = attachment.mimeType.toLowerCase();
      mediaType =
        mt === "image/png" ? "image/png"
        : mt === "image/gif" ? "image/gif"
        : mt === "image/webp" ? "image/webp"
        : "image/jpeg";
    } catch (err) {
      logger.warn("photo_triage.fetch_failed", { url: attachment.storageUrl, err: String(err) });
      return { ...SAFE_FALLBACK, description: "The photo was unclear." };
    }

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: TRIAGE_SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: mediaType, data: imageData },
            },
            { type: "text", text: "Triage this home issue." },
          ] as never,
        },
      ],
      ctx,
      purpose: "classifier",
      maxTokens: 340,
    });

    try {
      const parsed = JSON.parse(stripJsonFences(result.content ?? "{}")) as Partial<PhotoTriageResult>;
      const description =
        typeof parsed.description === "string" && parsed.description.trim()
          ? parsed.description
          : "The photo was unclear.";
      return {
        description,
        category: parsed.category ?? SAFE_FALLBACK.category,
        urgency: parsed.urgency ?? SAFE_FALLBACK.urgency,
        safetyFlags: Array.isArray(parsed.safetyFlags) ? parsed.safetyFlags : [],
      };
    } catch {
      logger.warn("photo_triage.json_parse_failed", { raw: result.content });
      return { ...SAFE_FALLBACK, description: "The photo was unclear." };
    }
  },
});
