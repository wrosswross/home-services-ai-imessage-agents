// Prospect tools (text-first provider onboarding). Bound to one signup draft:
// the prospect has no tenant, so nothing here touches tenant data.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { NEXT_STEP_MARKER } from "@/agents/shared/record-only-tools";
import type { AkTool } from "@/agents/shared/tools-adapter";
import { requireCtx } from "@/lib/context";
import { formatDocumentMoney } from "@/lib/documents/document-delivery";
import { openFounderGroup } from "@/lib/first-session/founder-group";
import { buildAgentFounderIntro } from "@/lib/first-session/founder-handoff";
import { writeFirstSessionState } from "@/lib/first-session/state";
import { sendFounderHandoffAlert } from "@/lib/internal-review/send";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { warmLinkPreview } from "@/lib/prospect/warm-link-preview";
import {
  buildSampleQuotePageUrl,
  createSampleQuote,
  issueSignupLink,
  missingSignupFields,
  sampleQuoteTotalCents,
  updateSignupDraft,
} from "@/lib/prospect/draft";
import { trackProspectEvent } from "@/lib/prospect/track";
import { buildCustomerTools } from "@/lib/tools/prospect/customer-tools";
import { buildReviewsTools } from "@/lib/tools/prospect/reviews-tools";
import { buildRouteTools } from "@/lib/tools/prospect/route-tools";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

async function loadDraft(draftId: string) {
  return prisma.providerSignupDraft.findUnique({ where: { id: draftId } });
}

function missingLine(missing: string[]): string {
  return missing.length === 0
    ? "Every signup detail we collect by text is in."
    : `Still missing for signup: ${missing.join(", ")}.`;
}

export function buildProspectTools(draftId: string): AkTool[] {
  const recordSignupDetails = createTool({
    name: "record_signup_details",
    description:
      "Save anything the provider told you about themselves or their business. " +
      "Call it whenever they mention their name, business name, email, where they work, " +
      "the services they offer, what they charge, or something that belongs in a short bio. " +
      "When they say a price for a service, pass it in servicePrices so their booking page has it at signup. " +
      "Only pass what they actually said. Never guess.",
    parameters: z.object({
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      businessName: z.string().optional(),
      email: z.string().email().optional(),
      serviceArea: z
        .string()
        .optional()
        .describe("City or area they work in, e.g. 'Decatur, GA'"),
      services: z
        .array(z.string())
        .optional()
        .describe("Services in their words, e.g. ['lawn care', 'mulch']"),
      servicePrices: z
        .array(
          z.object({
            name: z.string().describe("The service, in their words"),
            priceCents: z
              .number()
              .int()
              .min(0)
              .describe("Price in CENTS, e.g. $150 is 15000. Do NOT pass dollars."),
            pricingType: z
              .enum(["flat", "hourly", "per_unit", "starts_at"])
              .optional()
              .describe("flat (default), hourly, per_unit (needs unitLabel), starts_at for 'from $X'"),
            unitLabel: z.string().optional().describe("For per_unit, e.g. 'sq ft', 'car'"),
          }),
        )
        .optional()
        .describe("Only prices they actually said. Never guess a price."),
      bio: z
        .string()
        .optional()
        .describe("One or two sentences about the business, in their voice"),
    }),
    handler: async (input) => {
      const draft = await loadDraft(draftId);
      if (!draft) return formatToolFailed("signup draft not found");
      const updated = await updateSignupDraft(draft, input);
      // The email is what the link waits on: name that step so the loop keeps
      // going to send_signup_link instead of finishing on this save.
      const linkDue = Boolean(updated.email) && !updated.signupLinkSentAt && !updated.claimedAt;
      return formatToolOk(
        `Saved. ${missingLine(missingSignupFields(updated))}` +
          (linkDue ? ` ${NEXT_STEP_MARKER} call send_signup_link and share the link.` : ""),
      );
    },
  });

  const draftSampleQuote = createTool({
    name: "draft_sample_quote",
    description:
      "Make a sample quote with the provider's business name on it, to show what Village does. " +
      "Needs the business name saved first (record_signup_details), a customer name, and line items " +
      "with prices the provider gave you. Never invent prices. The address is optional. " +
      "If they have no customer in mind, use a made-up one like 'Sample Customer' instead of asking again. " +
      "Returns a link to the quote: put it in your reply on its own line. " +
      "It is NOT sent to the customer and cannot be until they sign up.",
    parameters: z.object({
      customerName: z.string(),
      customerAddress: z.string().optional(),
      lineItems: z
        .array(
          z.object({
            name: z.string(),
            unitPriceCents: z
              .number()
              .int()
              .positive()
              .describe("Price per unit in CENTS, e.g. $150 is 15000"),
            quantity: z.number().int().positive().default(1),
            unitLabel: z.string().optional().describe("e.g. 'yard', 'hour'"),
          }),
        )
        .min(1),
      notes: z.string().optional(),
    }),
    handler: async (input) => {
      const draft = await loadDraft(draftId);
      if (!draft) return formatToolFailed("signup draft not found");
      if (!draft.businessName?.trim()) {
        return "Ask for their business name first so it goes on the quote, then save it with record_signup_details.";
      }
      const lineItems = input.lineItems.map((li) => ({
        name: li.name.trim(),
        unitPriceCents: li.unitPriceCents,
        quantity: li.quantity ?? 1,
        unitLabel: li.unitLabel?.trim() || null,
      }));
      try {
        const quote = await createSampleQuote({
          draftId,
          customerName: input.customerName,
          customerAddress: input.customerAddress,
          lineItems,
          notes: input.notes,
        });
        const totalCents = sampleQuoteTotalCents(lineItems);
        const total = formatDocumentMoney(totalCents);
        void trackProspectEvent(draft.conversationId, "prospect_sample_quote_drafted", {
          total_cents: totalCents,
          line_item_count: lineItems.length,
        });
        const pageUrl = buildSampleQuotePageUrl(quote.token);
        void warmLinkPreview(pageUrl);
        return formatToolOk(
          `Sample quote for ${quote.customerName}, ${total}. Link (shows the quote, with a PDF download): ${pageUrl} ` +
            "Not sent to the customer.",
        );
      } catch (err) {
        logger.error("prospect.sample_quote_failed", { err: String(err), draftId });
        return formatToolFailed("could not make the sample quote. Do not share a link.");
      }
    },
  });

  const sendSignupLink = createTool({
    name: "send_signup_link",
    description:
      "Create the provider's pre-filled signup link. Everything they told you is filled in; " +
      "they add a password and agree to the terms. Sample quotes carry over to their account. " +
      "Use it once they have seen value (a sample quote, or a clear answer to what they asked) " +
      "and want to use Village for real, or when they ask how to sign up. " +
      "Needs their email. Returns the link: put it in your reply on its own line.",
    parameters: z.object({}),
    handler: async () => {
      const draft = await loadDraft(draftId);
      if (!draft) return formatToolFailed("signup draft not found");
      if (draft.claimedAt) {
        return "They already finished signing up. Tell them to log in to the Village app.";
      }
      const blocking = missingSignupFields(draft).filter((f) => f === "email");
      if (blocking.length > 0) {
        return `Ask for ${blocking.join(" and ")} first, save it, then call this again.`;
      }
      const { url } = await issueSignupLink(draft);
      void trackProspectEvent(draft.conversationId, "prospect_signup_link_sent", {
        missing_fields: missingSignupFields(draft),
      });
      void warmLinkPreview(url);
      return formatToolOk(
        `Signup link (valid 7 days): ${url} ${missingLine(missingSignupFields(draft))} ` +
          "Anything missing can be filled in on the form.",
      );
    },
  });

  // The shared line can't always tell a homeowner from a business owner up
  // front (a homeowner texts an ad keyword, or answers JOIN with "I need my
  // gutters done"). This hands the thread to the homeowner agent from the
  // next text on; it already has the whole conversation.
  const switchToHomeowner = createTool({
    name: "switch_to_homeowner",
    description:
      "Call when it's clear they don't run a business and need work done at their own house. " +
      "From their next text on, Village helps them find a local pro instead of signing them up. " +
      "After calling, ask what they need done and where (zip or neighborhood).",
    parameters: z.object({}),
    handler: async () => {
      const ctx = requireCtx();
      await writeFirstSessionState(ctx.conversationId, "done");
      void trackProspectEvent(ctx.conversationId, "prospect_switched_to_homeowner", {});
      return formatToolOk(
        "Switched. Ask what they need done and where. Don't mention signup again.",
      );
    },
  });

  // The safety net: when a person is the better answer (they ask for one, a
  // hot lead, or the agent is stuck), open the same lead + the founder + Village
  // group text the homepage poll uses. Idempotent per thread, so a second
  // call points back to the open group instead of starting another.
  const bringInFounder = createTool({
    name: "bring_in_founder",
    description:
      "Start a group text with them and Avery Hollis, Village's founder, and email Avery a heads up. " +
      "Call when they ask for a person, Avery, or a call; when they're a strong lead " +
      "(ready to sign up a crew, several trucks, wants help selling or growing the business); " +
      "or when you've tried twice and still can't help with something that matters to them. " +
      "Write reason as one short line to Avery that finishes the sentence 'Avery, Noe from Shine Up ...', " +
      "e.g. 'wants to talk through pricing for commercial truck washes'.",
    parameters: z.object({
      reason: z.string().min(3).max(200),
    }),
    handler: async ({ reason }) => {
      const ctx = requireCtx();
      const [draft, actor] = await Promise.all([
        loadDraft(draftId),
        prisma.actor.findUnique({
          where: { id: ctx.actorId },
          select: { phoneE164: true },
        }),
      ]);
      if (!actor?.phoneE164) {
        return formatToolFailed("No phone number on this thread, so no group text. Tell them Avery will reach out.");
      }
      const intro = buildAgentFounderIntro({
        firstName: draft?.firstName ?? null,
        businessName: draft?.businessName ?? null,
        reason,
      });
      let opened: Awaited<ReturnType<typeof openFounderGroup>>;
      try {
        opened = await openFounderGroup({
          dmConversationId: ctx.conversationId,
          leadActorId: ctx.actorId,
          leadPhoneE164: actor.phoneE164,
          path: "agent",
          intro,
        });
      } catch (err) {
        opened = { ok: false, reason: err instanceof Error ? err.message : String(err) };
      }
      if (opened.ok && opened.replayed) {
        return formatToolOk(
          "Avery is already in a group text with them. Point them there instead of starting another.",
        );
      }
      void trackProspectEvent(ctx.conversationId, "prospect_brought_in_founder", {
        groupOpened: opened.ok,
      });
      try {
        await sendFounderHandoffAlert({
          path: "agent",
          phoneE164: actor.phoneE164,
          conversationId: ctx.conversationId,
          answer: reason,
          groupOpened: opened.ok,
        });
      } catch (err) {
        logger.error("bring_in_founder.alert_failed", {
          conversationId: ctx.conversationId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      if (!opened.ok) {
        logger.error("bring_in_founder.group_failed", {
          conversationId: ctx.conversationId,
          reason: opened.reason,
        });
        return formatToolFailed(
          "The group text didn't start, but Avery got an email with their number. Tell them Avery is going to text them directly soon. Don't say a group text started.",
        );
      }
      return formatToolOk(
        "Group text started with them and Avery, with a short intro. Tell them in one line that you started a group text with Avery. Keep helping here if they ask.",
      );
    },
  });

  return [
    recordSignupDetails,
    draftSampleQuote,
    sendSignupLink,
    switchToHomeowner,
    bringInFounder,
    ...buildRouteTools(draftId),
    ...buildCustomerTools(draftId),
    ...buildReviewsTools(draftId),
  ] as unknown as AkTool[];
}
