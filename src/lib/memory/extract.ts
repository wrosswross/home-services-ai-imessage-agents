import {
  type MemoryEntryCategory,
  type MemoryEntrySource,
  type MemoryWrittenBy,
} from "@prisma/client";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { inngest } from "@/inngest/client";
import * as providerData from "@/lib/provider/provider-data";
import type { Ctx } from "@/lib/resolver";

// ─── Public types ─────────────────────────────────────────────────────────────

export type ExtractionPerspective = "provider" | "customer";

export type ExtractionInput = {
  tenantId: string;
  conversationId: string;
  messageId: string;
  actorId: string;
  body: string;
  agentReply: string | null;
  mode: string;
  channel: string;
  /**
   * Who is speaking this turn. Drives the extraction prompt, writtenBy, and
   * the hard gate that customer-sourced turns never create BusinessDirective.
   * Defaults from mode when omitted (provider_dm → provider, else customer).
   */
  perspective?: ExtractionPerspective;
};

type ExtractedItem = {
  type: "customer_memory" | "business_directive" | "one_time_action" | "none";
  customerIdentifier: string | null;
  content: string;
  category: string;
  supersedes: string | null;
  /** Optional entity links when clearly stated. */
  bookingId?: string | null;
  propertyKey?: string | null;
  crewMemberId?: string | null;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asUuidOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !UUID_RE.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function asPropertyKeyOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > 200) return null;
  return trimmed;
}

const CUSTOMER_PRICING_PREFIX = "[unconfirmed customer report] ";

// ─── System prompts ───────────────────────────────────────────────────────────

const EXTRACTION_SYSTEM = `You are analyzing a message from a home services provider to their AI assistant (Village). Identify any information worth remembering for future interactions.

Classify each piece of information into exactly one type:

1. "customer_memory": a fact about a specific customer (name, preference, discount, relationship note, phone call debrief, gate code, pet info, scheduling preference).
2. "business_directive": a standing instruction that applies across multiple customers ("always ask for photos", "minimum job is $150", "we don't do commercial").
3. "one_time_action": a request to do something right now with no future relevance ("tell Karen I'm running late"). Do NOT store these.
4. "none": nothing worth remembering (scheduling queries, tool requests, chitchat).

For each extracted item, return:
- "type": one of the four values above
- "customerIdentifier": name, phone, or email of the customer (null for business_directive and none)
- "content": a concise, third-person statement of the fact ("Karen Williams gets a 10% repeat customer discount")
- "category": one of: pricing | preference | logistics | relationship | history | service_detail | standing_instruction
- "supersedes": brief description of what this might replace, or null
- "bookingId": UUID of a booking when explicitly named, else null
- "propertyKey": stable address or property label when clear (e.g. "123 Oak St"), else null
- "crewMemberId": UUID of a crew member when explicitly named, else null

Return a JSON array. Return [] if nothing is worth remembering.`;

const HOMEOWNER_EXTRACTION_SYSTEM = `You are analyzing a message from a homeowner to their service provider's AI assistant (Village). Identify any self-reported facts worth remembering for the provider-customer relationship.

Look for:
- Address or location details
- Scheduling preferences ("I prefer mornings", "Thursdays work best")
- Property details ("3 bedroom house", "fenced yard")
- Access information ("gate code", "key under mat")
- Relationship context ("you did great work last time", "my neighbor recommended you")
- Contact preferences

For each item, return:
- "type": "customer_memory" or "none"
- "customerIdentifier": null (the homeowner is the customer)
- "content": a concise, third-person statement
- "category": one of: preference | logistics | relationship | history | service_detail | pricing
- "supersedes": what this might replace, or null
- "bookingId": UUID when explicitly named, else null
- "propertyKey": address or property label when clear, else null
- "crewMemberId": null (homeowners do not name crew UUIDs)

Return a JSON array. Return [] if nothing is worth remembering. Do not return business_directive.`;

// ─── Main extraction function ─────────────────────────────────────────────────

export async function extractMemoryEntries(
  input: ExtractionInput,
  ctx: Ctx,
): Promise<{ entriesWritten: number }> {
  // Idempotency: skip if entries already exist for this messageId
  const existing = await prisma.customerMemoryEntry.findFirst({
    where: { sourceMessageId: input.messageId },
    select: { id: true },
  });
  if (existing) {
    logger.info("memory.extract.skipped_duplicate", { messageId: input.messageId });
    return { entriesWritten: 0 };
  }

  const existingDirective = await prisma.businessDirective.findFirst({
    where: { sourceMessageId: input.messageId },
    select: { id: true },
  });
  if (existingDirective) return { entriesWritten: 0 };

  const isProviderMode =
    input.perspective === "provider" ||
    (input.perspective == null && input.mode === "provider_dm");
  const system = isProviderMode ? EXTRACTION_SYSTEM : HOMEOWNER_EXTRACTION_SYSTEM;
  const writtenBy: MemoryWrittenBy = isProviderMode ? "provider" : "customer";

  const speakerLabel = isProviderMode ? "Provider" : "Customer";
  const result = await callClaude({
    model: CLAUDE_HAIKU,
    system,
    messages: [
      {
        role: "user",
        content: `${speakerLabel} message: "${input.body}"${input.agentReply ? `\n\nVillage replied: "${input.agentReply}"` : ""}`,
      },
    ],
    ctx,
    purpose: "classifier",
    maxTokens: 680,
  });

  let items: ExtractedItem[] = [];
  try {
    const parsed = JSON.parse(result.content ?? "[]");
    items = Array.isArray(parsed) ? parsed : [];
  } catch {
    logger.warn("memory.extract.parse_failed", { messageId: input.messageId });
    return { entriesWritten: 0 };
  }

  let entriesWritten = 0;

  for (const item of items) {
    if (item.type === "none" || item.type === "one_time_action") continue;

    if (item.type === "customer_memory") {
      let customerActorId: string | null = null;

      if (isProviderMode && item.customerIdentifier) {
        const isPhone = /^\+?\d[\d\s()-]{6,}$/.test(item.customerIdentifier.trim());
        const isEmail = item.customerIdentifier.includes("@");
        const results = await providerData.lookupCustomer(input.tenantId, {
          phone: isPhone ? item.customerIdentifier.replace(/\s/g, "") : undefined,
          email: isEmail ? item.customerIdentifier : undefined,
          name: !isPhone && !isEmail ? item.customerIdentifier : undefined,
        });
        if (results.length === 1 && results[0]!.userId) {
          const actor = await prisma.actor.findFirst({
            where: { linkedUserId: results[0]!.userId },
            select: { id: true },
          });
          customerActorId = actor?.id ?? null;
        }
      } else if (!isProviderMode) {
        customerActorId = input.actorId;
      }

      const source = determineSource(input.mode, input.channel);
      const category = mapCategory(item.category);
      const isCustomerPricing = !isProviderMode && category === "pricing";
      const content = isCustomerPricing
        ? item.content.startsWith(CUSTOMER_PRICING_PREFIX)
          ? item.content
          : `${CUSTOMER_PRICING_PREFIX}${item.content}`
        : item.content;
      const confidence = isCustomerPricing ? 0.45 : 0.9;

      await prisma.customerMemoryEntry.create({
        data: {
          tenantId: input.tenantId,
          customerActorId: customerActorId ?? input.actorId,
          source,
          category,
          content,
          confidence,
          writtenBy,
          bookingId: asUuidOrNull(item.bookingId),
          propertyKey: asPropertyKeyOrNull(item.propertyKey),
          crewMemberId: asUuidOrNull(item.crewMemberId),
          sourceConversationId: input.conversationId,
          sourceMessageId: input.messageId,
        },
      });
      entriesWritten++;
    }

    if (item.type === "business_directive") {
      // Hard gate: customer-sourced turns never write standing provider rules,
      // even if the model misclassifies. Check perspective, not model output.
      if (!isProviderMode) {
        logger.info("memory.extract.skipped_customer_directive", {
          messageId: input.messageId,
          mode: input.mode,
        });
        continue;
      }

      const scope = item.customerIdentifier ? "specific_customer" : "all_customers";

      await prisma.businessDirective.create({
        data: {
          tenantId: input.tenantId,
          scope,
          scopeValue: item.customerIdentifier ?? null,
          content: item.content,
          sourceConversationId: input.conversationId,
          sourceMessageId: input.messageId,
        },
      });
      entriesWritten++;
    }
  }

  // Emit consolidation event for each distinct customer actor written
  if (entriesWritten > 0) {
    const newEntries = await prisma.customerMemoryEntry.findMany({
      where: { sourceMessageId: input.messageId },
      select: { customerActorId: true },
      distinct: ["customerActorId"],
    });

    for (const entry of newEntries) {
      await inngest.send({
        name: "comms/memory.consolidate",
        data: {
          tenantId: input.tenantId,
          customerActorId: entry.customerActorId,
        },
      });
    }
  }

  return { entriesWritten };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function determineSource(mode: string, channel: string): MemoryEntrySource {
  if (mode === "provider_dm") return channel === "email" ? "provider_email" : "provider_chat";
  if (mode === "homeowner_dm") return channel === "email" ? "homeowner_email" : "homeowner_sms";
  if (mode === "customer_group") return "group_chat";
  return "observation";
}

function mapCategory(raw: string): MemoryEntryCategory {
  const valid: MemoryEntryCategory[] = [
    "pricing", "preference", "logistics", "relationship",
    "history", "service_detail", "standing_instruction",
  ];
  if (valid.includes(raw as MemoryEntryCategory)) return raw as MemoryEntryCategory;
  return "logistics";
}
