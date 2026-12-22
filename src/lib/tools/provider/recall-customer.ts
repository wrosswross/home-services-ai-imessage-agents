import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as providerData from "@/lib/provider/provider-data";
import { loadMemorySummary } from "@/lib/memory/consolidate";
import { prisma } from "@/lib/prisma";

function formatCrmRecall(customer: providerData.CustomerRecord): string {
  const firstName = customer.firstName ?? "Unknown";
  const lastName = customer.lastName ? ` ${customer.lastName}` : "";
  const phone = customer.phone ?? "not on file";
  const email = customer.email ?? "not on file";
  const addressParts = [
    customer.addressLine1,
    [customer.city, customer.state].filter(Boolean).join(", ") || null,
    customer.zip,
  ].filter(Boolean);
  const address = addressParts.length > 0 ? addressParts.join(", ") : "not on file";
  const notes = customer.clientNote?.trim()
    ? customer.clientNote.trim()
    : "No CRM notes on file yet.";

  return [
    `Customer: ${firstName}${lastName}`,
    `Phone: ${phone}`,
    `Email: ${email}`,
    `Address: ${address}`,
    "──────────────────────",
    "CRM notes:",
    notes,
  ].join("\n");
}

export const recallCustomer = createTool({
  name: "recall_customer",
  description:
    "Recall everything Village knows about a customer relationship. Returns " +
    "stored preferences, notes, pricing history, and recent activity. " +
    "Works for app users and saved CRM customers (by name/phone/email).",
  parameters: z.object({
    customerIdentifier: z.string().describe(
      "Customer's name, phone number, or email.",
    ),
  }),
  handler: async ({ customerIdentifier }, _opts): Promise<string> => {
    const ctx = requireCtx();

    if (!customerIdentifier || typeof customerIdentifier !== "string") {
      return "Which customer? Give me a name, phone, or email.";
    }

    const isPhone = /^\+?\d[\d\s()-]{6,}$/.test(customerIdentifier.trim());
    const isEmail = customerIdentifier.includes("@");

    const results = await providerData.lookupCustomer(ctx.tenantId, {
      phone: isPhone ? customerIdentifier.replace(/\s/g, "") : undefined,
      email: isEmail ? customerIdentifier : undefined,
      name: !isPhone && !isEmail ? customerIdentifier : undefined,
    });

    if (results.length === 0) {
      return `No customer found matching "${customerIdentifier}".`;
    }

    if (results.length > 1) {
      const list = results
        .map((r, i) => {
          const name = [r.firstName, r.lastName].filter(Boolean).join(" ") || "Unknown";
          return `${i + 1}. ${name}`;
        })
        .join("\n");
      return `Found ${results.length} matches - which one?\n${list}`;
    }

    const customer = results[0]!;
    const firstName = customer.firstName ?? "Unknown";
    const lastName = customer.lastName ? ` ${customer.lastName}` : "";

    // CRM-only (or any hit without a User): return CRM fields + notes.
    // Do not hard-stop on missing user/actor - CRM contact info is enough.
    if (!customer.userId) {
      if (customer.crmCustomerId || customer.source === "crm") {
        return formatCrmRecall(customer);
      }
      return `Found ${firstName}${lastName} but no linked user profile or CRM record to recall.`;
    }

    const customerActor = await prisma.actor.findFirst({
      where: { linkedUserId: customer.userId },
      select: { id: true, phoneE164: true, email: true },
    });

    if (!customerActor) {
      // User exists but no messaging history - still surface CRM/client note if present.
      const phone = customer.phone ?? "not on file";
      const email = customer.email ?? "not on file";
      const noteLine = customer.clientNote?.trim()
        ? `\nNotes: ${customer.clientNote.trim()}`
        : "";
      return `${firstName}${lastName} - no messaging history with Village yet.\nPhone: ${phone}\nEmail: ${email}${noteLine}`;
    }

    const summary = await loadMemorySummary(ctx.tenantId, customerActor.id);

    let memorySection: string;
    if (summary) {
      memorySection = summary;
    } else {
      const rawEntries = await prisma.customerMemoryEntry.findMany({
        where: {
          tenantId: ctx.tenantId,
          customerActorId: customerActor.id,
          validUntil: null,
        },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { category: true, content: true, createdAt: true },
      });

      if (rawEntries.length > 0) {
        memorySection = rawEntries
          .map((e) => `- [${e.category}] ${e.content}`)
          .join("\n");
      } else {
        memorySection = "No stored memory for this customer yet.";
      }
    }

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const events = await prisma.conversationEvent.findMany({
      where: {
        tenantId: ctx.tenantId,
        customerActorId: customerActor.id,
        createdAt: { gte: thirtyDaysAgo },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { kind: true, summary: true, createdAt: true },
    });

    const eventSection = events.length > 0
      ? events.map((e) => {
          const date = e.createdAt.toISOString().slice(0, 10);
          return `- ${date}: ${e.summary}`;
        }).join("\n")
      : "No recent activity.";

    const phone = customerActor.phoneE164 ?? customer.phone ?? "not on file";
    const email = customerActor.email ?? customer.email ?? "not on file";

    return [
      `Customer: ${firstName}${lastName}`,
      `Phone: ${phone}`,
      `Email: ${email}`,
      "──────────────────────",
      memorySection,
      "",
      "Recent activity:",
      eventSection,
    ].join("\n");
  },
});
