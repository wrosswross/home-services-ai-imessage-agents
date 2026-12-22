import { createTool } from "@inngest/agent-kit";
import { z } from "zod";
import { createHash } from "node:crypto";

import { requireCtx } from "@/lib/context";
import { dispatchToCrew } from "@/lib/delivery/dispatch-to-crew";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { setPendingCrewRelay } from "@/lib/inbox/pending-crew-relay";
import {
  localizeChannelName,
  localizeProviderCopy,
} from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { CrewRosterEntry } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] || "the crew member";
}

function normalizeName(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/g, " ");
}

function phoneDigits(input: string): string {
  return input.replace(/\D/g, "");
}

/** Match active crew by full name, first name, or phone. */
function matchCrewMembers(
  roster: CrewRosterEntry[],
  identifier: string,
): CrewRosterEntry[] {
  const active = roster.filter((m) => m.isActive);
  const id = normalizeName(identifier);
  if (!id) return [];

  const idPhone = tryNormalizePhone(identifier);
  const idDigits = phoneDigits(identifier);

  const byPhone = active.filter((m) => {
    if (!m.phone) return false;
    const memberPhone = tryNormalizePhone(m.phone);
    if (idPhone && memberPhone && idPhone === memberPhone) return true;
    if (idDigits.length >= 7) {
      const memberDigits = phoneDigits(m.phone);
      return (
        memberDigits === idDigits ||
        memberDigits.slice(-10) === idDigits.slice(-10)
      );
    }
    return false;
  });
  if (byPhone.length > 0) return byPhone;

  const exact = active.filter((m) => normalizeName(m.name) === id);
  if (exact.length === 1) return exact;
  if (exact.length > 1) return exact;

  const firstNameHits = active.filter(
    (m) => normalizeName(firstNameOf(m.name)) === id,
  );
  return firstNameHits;
}

export const relayToCrew = createTool({
  name: "relay_to_crew",
  description:
    "Send a message to a crew member on the provider's behalf via SMS. " +
    "Resolve the crew member by name or phone from the provider's active crew roster. " +
    "Always pass the crew member's actual name when possible. Do NOT pass bare pronouns " +
    "(him, her, them) unless that person was just named in the same request. " +
    "For time-sensitive messages (running late, on my way), set urgent=true to skip confirmation.",
  parameters: z.object({
    crewIdentifier: z.string().describe(
      "Crew member's full name or phone number. Prefer full name over pronouns.",
    ),
    message: z.string().max(500).describe(
      "What to communicate to the crew member. Do not include greetings or sign-offs.",
    ),
    urgent: z.boolean().optional().default(false).describe(
      "If true, send immediately without confirmation. Use for time-sensitive updates like 'running late' or 'on my way'.",
    ),
  }),
  handler: async (
    { crewIdentifier, message, urgent },
    _opts,
  ): Promise<string> => {
    const ctx = requireCtx();

    const providerLanguage = await loadProviderPreferredLanguage(
      ctx.tenantId,
      ctx.conversationId,
    );

    if (!crewIdentifier || typeof crewIdentifier !== "string") {
      return providerLanguage === "es"
        ? "¿A qué miembro del equipo le escribo? Dime su nombre."
        : providerLanguage === "uk"
          ? "Якому члену команди написати? Назви ім'я."
          : "Which crew member should I message? Say their name.";
    }
    if (!message || typeof message !== "string") {
      return providerLanguage === "es"
        ? "¿Qué les digo?"
        : providerLanguage === "uk"
          ? "Що їм передати?"
          : "What should I tell them?";
    }

    const roster = await providerData.getCrewRoster(ctx.tenantId);
    const matches = matchCrewMembers(roster, crewIdentifier);

    if (matches.length === 0) {
      return `No active crew member found matching "${crewIdentifier}".`;
    }

    if (matches.length > 1) {
      const list = matches
        .map((m, i) => {
          const phone = m.phone ? ` - ${m.phone}` : "";
          return `${i + 1}. ${m.name}${phone}`;
        })
        .join("\n");
      return `Found ${matches.length} matches, which one?\n${list}`;
    }

    const member = matches[0]!;
    const firstName = firstNameOf(member.name);

    if (!member.phone || !tryNormalizePhone(member.phone)) {
      return (
        `${firstName} doesn't have a phone number on file, so I have no way to text them. ` +
        "Add their phone on the crew roster, or contact them directly."
      );
    }

    const phoneE164 = tryNormalizePhone(member.phone)!;
    const body = message.trim();

    // Prefer an existing crew actor for event linkage (may be null if not provisioned yet).
    const crewActor = await prisma.actor.findUnique({
      where: { phoneE164 },
      select: { id: true },
    });

    if (!urgent) {
      await setPendingCrewRelay(ctx.conversationId, {
        crewMemberId: member.id,
        crewActorId: crewActor?.id ?? null,
        crewDisplayName: member.name,
        crewFirstName: firstName,
        toPhoneE164: phoneE164,
        body,
        createdAt: new Date().toISOString(),
      });
      const preview = localizeProviderCopy("relay_send_preview", providerLanguage, {
        name: firstName,
        channel: localizeChannelName("sms", providerLanguage),
        message: body,
      });
      const confirm = localizeProviderCopy("relay_send_confirm", providerLanguage);
      // Crew texts are 1:1 (not the customer quote/invoice group).
      return `${preview}\n${confirm}\n(Sends as a 1:1 SMS to ${firstName}, not a group chat.)`;
    }


    await prisma.conversationEvent.create({
      data: {
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        customerActorId: crewActor?.id ?? null,
        kind: "provider_relay",
        summary: `Provider relayed to crew ${firstName}: "${body}"`,
        metadata: {
          channel: "sms",
          urgent: true,
          target: "crew",
          crewMemberId: member.id,
        },
      },
    });

    logger.info("relay_to_crew.queued", {
      tenantId: ctx.tenantId,
      crewMemberId: member.id,
      channel: "sms",
      urgent,
    });

    const dispatch = await dispatchToCrew({
      tenantId: ctx.tenantId,
      crewMemberId: member.id,
      toPhoneE164: phoneE164,
      body,
      crewActorId: crewActor?.id ?? null,
      idempotencyKey: `relay-crew:${ctx.tenantId}:${member.id}:${createHash("sha256").update(body).digest("hex").slice(0, 16)}`,
    });

    if (!dispatch.ok) {
      return formatToolFailed(
        `Could not reach ${firstName} (${dispatch.reason}). Nothing was sent.`,
      );
    }

    return formatToolOk(
      `Message accepted for delivery to ${firstName} via ${dispatch.channel} (1:1 SMS, not a group chat).`,
    );
  },
});
