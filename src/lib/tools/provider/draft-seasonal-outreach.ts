import { createTool } from "@inngest/agent-kit";
import { z } from "zod";
import { Prisma } from "@prisma/client";

import { requireCtx } from "@/lib/context";
import { ctxStore } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";

export const draftSeasonalOutreach = createTool({
  name: "draft_seasonal_outreach",
  description:
    "Draft seasonal reminder emails for past customers in a service category. " +
    "Creates drafts for provider review before sending. " +
    "Example: 'send spring reminders to lawn care customers.'",
  parameters: z.object({
    category: z.string().describe("Service category, e.g. lawn care, gutter cleaning"),
    message: z.string().optional().describe("Custom message body, or let Village draft one"),
    seasonContext: z.string().optional().describe("Season context, e.g. spring, fall, end of year"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    // Past customers with completed bookings in this service category.
    // DISTINCT ON collapses to one row per user, keeping the most recent booking.
    const customers = await prisma.$queryRaw<Array<{
      user_id: string;
      first_name: string | null;
      last_name: string | null;
      email: string | null;
      last_booking_at: Date | null;
    }>>(Prisma.sql`
      SELECT DISTINCT ON (u.id)
        u.id AS user_id,
        u.first_name,
        u.last_name,
        u.email,
        b.scheduled_at AS last_booking_at
      FROM public.bookings b
      JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
      JOIN public.users u ON u.id = cp.user_id
      JOIN public.service_offerings so ON so.id = b.service_offering_id
      JOIN public.service_categories sc ON sc.id = so.service_category_id
      WHERE b.provider_profile_id = ${ctx.tenantId}::uuid
        AND LOWER(sc.name) LIKE LOWER(${`%${input.category}%`})
        AND b.status IN ('completed', 'paid_out')
      ORDER BY u.id, b.scheduled_at DESC
      LIMIT 50
    `);

    const emailCustomers = customers.filter((c) => c.email);

    if (emailCustomers.length === 0) {
      return (
        `No past customers with email addresses found for "${input.category}". ` +
        "Try a broader category name."
      );
    }

    const provider = await prisma.$queryRaw<Array<{
      business_name: string | null;
    }>>(Prisma.sql`
      SELECT business_name FROM public.provider_profiles
      WHERE id = ${ctx.tenantId}::uuid LIMIT 1
    `);
    const businessName = provider[0]?.business_name ?? "Your service provider";

    // Generate a template if the provider didn't supply a custom message
    let template = input.message;
    if (!template) {
      const season = input.seasonContext ?? "this season";
      const result = await ctxStore.run(ctx, () =>
        callClaude({
          model: CLAUDE_HAIKU,
          system:
            "You write short, friendly reminder emails for a home services business. " +
            "Keep it under 100 words. No emojis. No em dashes. " +
            "Use simple punctuation (periods, commas).",
          messages: [{
            role: "user",
            content:
              `Write a seasonal reminder email for ${businessName} to past ${input.category} customers. ` +
              `Season: ${season}. Remind them it's time to schedule their ${input.category} service again. ` +
              "Include a call to action to reply to schedule.",
          }],
          ctx,
          purpose: "classifier",
          maxTokens: 340,
        }),
      );
      template =
        result.content ??
        `Hi! ${season} is here and it's time to schedule your ${input.category} service. ` +
        `Reply to this email to get on the calendar. - ${businessName}`;
    }

    let created = 0;
    for (const customer of emailCustomers) {
      const name = [customer.first_name, customer.last_name]
        .filter(Boolean)
        .join(" ") || "Valued Customer";
      const personalizedBody = `Hi ${customer.first_name ?? "there"},\n\n${template}`;

      await prisma.outboundQueueItem.create({
        data: {
          tenantId: ctx.tenantId,
          channel: "email",
          trigger: "seasonal_outreach",
          body: personalizedBody,
          subject: `${businessName} - ${input.seasonContext ?? "Seasonal"} ${input.category} reminder`,
          toEmail: customer.email!,
          toName: name,
          status: "pending_approval",
          requestedBy: ctx.actorId,
          scheduledFor: new Date(),
        },
      });
      created++;
    }

    const sample = emailCustomers[0]!;
    const sampleName = sample.first_name ?? "there";
    return [
      `Drafted ${created} ${input.category} reminder emails for past customers.`,
      "",
      `Sample (to ${sample.first_name} ${sample.last_name}):`,
      `Subject: ${businessName} - ${input.seasonContext ?? "Seasonal"} ${input.category} reminder`,
      `Body: Hi ${sampleName}, ${template}`,
      "",
      "Say 'approve' to send all, or 'cancel' to discard.",
    ].join("\n");
  },
});
