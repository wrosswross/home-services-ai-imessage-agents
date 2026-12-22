import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import * as publicWrite from "@/lib/provider/public-write";

/** Pull a phone or short fragment ("772", "the 772 number") out of free text. */
export function phoneLookupValue(identifier: string): string | undefined {
  const trimmed = identifier.trim();
  if (trimmed.includes("@")) return undefined;
  const digits = trimmed.replace(/\D/g, "");
  if (/^\+?\d[\d\s()-]{6,}$/.test(trimmed)) return trimmed.replace(/\s/g, "");
  if (/^\d{3,10}$/.test(trimmed)) return trimmed;
  if (digits.length >= 3 && digits.length <= 10 && /(?:number|phone|#)/i.test(trimmed)) {
    return digits;
  }
  return undefined;
}

export function extractAssignedDisplayName(
  note: string,
  displayName?: string,
): string | null {
  const explicit = displayName?.trim();
  if (explicit) return explicit;

  const trimmed = note.trim();
  const patterns = [
    /save\s+(.+?)\s+as\s+(?:his|her|their)\s+name/i,
    /(?:his|her|their|the)\s+name\s+is\s+(.+)/i,
    /name\s+is\s+(.+)/i,
  ];
  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    const captured = match?.[1]?.trim().replace(/[.!]+$/, "");
    if (captured) return captured;
  }
  return null;
}

function splitDisplayName(name: string): { firstName: string; lastName: string | null } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: name.trim(), lastName: null };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: null };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1]! };
}

function areaCodeLabel(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  const national = digits.length >= 10 ? digits.slice(-10) : digits;
  if (national.length < 3) return null;
  return `(${national.slice(0, 3)})`;
}

export const recordClientNote = createTool({
  name: "record_client_note",
  description:
    "Save or update a note about a customer for future reference. " +
    "Works for app users, saved CRM customers, and group-thread numbers that only exist as comms.actors " +
    "(match by name, phone, email, or a short fragment like '772' / 'the 772 number' when it uniquely identifies one actor). " +
    "Useful for gate codes, pet information, parking instructions, surface warnings, and saving a display name on a thread. " +
    "Call immediately after the provider gives you a note - no confirmation needed. " +
    "If the note is a name assignment, pass displayName (or write 'name is X'). " +
    "If the provider sends a photo alongside their note, pass the [image: <url>] URL as photoUrl.",
  parameters: z.object({
    customerIdentifier: z.string().describe(
      "Customer's full name, phone number, email, or a short phone fragment from a group thread (e.g. 772).",
    ),
    note: z.string().max(500).describe("The note to save"),
    displayName: z
      .string()
      .max(120)
      .optional()
      .describe("Explicit name to store on the actor when this is a name assignment."),
    photoUrl: z.string().url().optional().describe(
      "URL from a [image: <url>] marker if the provider sent a photo with the note.",
    ),
  }),
  handler: async (
    { customerIdentifier, note, displayName, photoUrl },
    _opts,
  ): Promise<string> => {
    const ctx = requireCtx();

    // Guard: customerIdentifier may be undefined if Claude omits it (Zod bypassed).
    if (!customerIdentifier || typeof customerIdentifier !== "string") {
      return "Who is this note for? Give me the customer's name, phone, or email.";
    }

    // Guard: note must also be present.
    if (!note || typeof note !== "string") {
      return "What should the note say?";
    }

    const phone = phoneLookupValue(customerIdentifier);
    const isEmail = customerIdentifier.includes("@");

    const results = await providerData.lookupCustomer(ctx.tenantId, {
      phone,
      email: isEmail ? customerIdentifier : undefined,
      name: !phone && !isEmail ? customerIdentifier : undefined,
    });

    if (results.length === 0) {
      return `No customer found matching "${customerIdentifier}" on your account.`;
    }

    if (results.length > 1) {
      const list = results
        .map((r, i) => {
          const name = [r.firstName, r.lastName].filter(Boolean).join(" ") || "Unknown";
          const location = [r.city, r.state].filter(Boolean).join(", ");
          const detail = location || r.phone || "";
          return `${i + 1}. ${name}${detail ? ` - ${detail}` : ""}`;
        })
        .join("\n");
      return `Found ${results.length} matches - which one?\n${list}`;
    }

    const customer = results[0]!;
    const noteWithPhoto = photoUrl ? `${note}\n[photo: ${photoUrl}]` : note;

    let isNew: boolean;
    try {
      if (customer.userId) {
        // User-linked path → public.client_notes (+ optional memory mirror below).
        ({ isNew } = await publicWrite.upsertClientNote(
          ctx.tenantId,
          customer.userId,
          note,
          photoUrl ?? null,
        ));
      } else if (customer.crmCustomerId) {
        // CRM-only path → public.customers.notes (append-when-different).
        ({ isNew } = await publicWrite.updateCrmCustomerNotes(
          ctx.tenantId,
          customer.crmCustomerId,
          noteWithPhoto,
        ));
      } else if (customer.actorId || customer.source === "actor") {
        isNew = await saveActorOnlyNote({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          customer,
          note: noteWithPhoto,
          displayName,
        });
        const assigned = extractAssignedDisplayName(note, displayName);
        const savedName =
          assigned ??
          [customer.firstName, customer.lastName].filter(Boolean).join(" ");
        const thread = areaCodeLabel(customer.phone);
        if (thread && savedName) {
          return `Saved on the ${thread} thread as ${savedName}.`;
        }
        if (thread) {
          return `Saved on the ${thread} thread.`;
        }
        return savedName ? `Saved on that thread as ${savedName}.` : "Saved on that thread.";
      } else {
        return "Which customer is this note for? I found a match but need a name or phone that maps to a saved CRM contact or app user.";
      }
    } catch (err) {
      logger.error("record_client_note.write_failed", { err: String(err), tenantId: ctx.tenantId });
      return `FAILED: could not save the note. It was not stored. Tell the provider and do NOT claim it was saved.`;
    }

    // Write to customer memory layer alongside public.client_notes
    // (User-linked only - CRM-only customers have no actor to attach memory to).
    if (customer.userId) {
      try {
        const customerActor = await prisma.actor.findFirst({
          where: { linkedUserId: customer.userId },
          select: { id: true },
        });
        if (customerActor) {
          await prisma.customerMemoryEntry.create({
            data: {
              tenantId: ctx.tenantId,
              customerActorId: customerActor.id,
              source: "crm_note",
              category: "logistics",
              content: note,
              sourceConversationId: ctx.conversationId,
            },
          });
        }
      } catch (err) {
        logger.warn("record_client_note.memory_write_failed", { err: String(err) });
      }
    }

    const firstName = customer.firstName ?? "that customer";
    const lastName = customer.lastName ? ` ${customer.lastName}` : "";
    const location = [customer.city, customer.state].filter(Boolean).join(", ");
    const contextStr = location ? ` (${location})` : "";
    const action = isNew ? "saved" : "updated";
    return `Note ${action} for ${firstName}${lastName}${contextStr}.`;
  },
});

async function saveActorOnlyNote(input: {
  tenantId: string;
  conversationId: string;
  customer: providerData.CustomerRecord;
  note: string;
  displayName?: string;
}): Promise<boolean> {
  let actorId = input.customer.actorId ?? null;
  if (!actorId && input.customer.phone) {
    const byPhone = await prisma.actor.findFirst({
      where: { phoneE164: input.customer.phone, kind: "homeowner" },
      select: { id: true },
    });
    actorId = byPhone?.id ?? null;
  }
  if (!actorId) {
    throw new Error("actor_only_note_missing_actor");
  }

  const assigned = extractAssignedDisplayName(input.note, input.displayName);
  if (assigned) {
    const { firstName, lastName } = splitDisplayName(assigned);
    await prisma.actor.update({
      where: { id: actorId },
      data: { firstName, lastName },
    });
  }

  await prisma.customerMemoryEntry.create({
    data: {
      tenantId: input.tenantId,
      customerActorId: actorId,
      source: "provider_chat",
      category: "relationship",
      content: input.note,
      writtenBy: "provider",
      sourceConversationId: input.conversationId,
    },
  });
  return true;
}
