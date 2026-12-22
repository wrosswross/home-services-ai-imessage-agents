/**
 * Resolve "she" / "her" / "the customer" to a person on the book.
 *
 * Prefer conversation focus, then the last homeowner who spoke in a customer
 * group, then a unique upcoming booking. Ask the provider to confirm only when
 * two sources disagree or nobody is implied.
 */

import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import {
  isBarePronoun,
  isDeicticOnly,
  loadConversationCustomerFocus,
  type ConversationCustomerFocus,
} from "@/lib/inbox/conversation-customer-focus";
import type { ProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

export type ImpliedCustomerResolution =
  | { status: "named"; name: string }
  | { status: "resolved"; name: string; source: "focus" | "group" | "booking" }
  | { status: "confirm"; message: string; names: string[] }
  | { status: "unknown"; message: string };

const IMPLIED_CUSTOMER_RE = /\b(she|he|they|her|him|them)\b/i;

/** Provider used a pronoun instead of a name ("she venmo'd", "send her a receipt"). */
export function inboundUsesImpliedCustomer(text: string): boolean {
  return IMPLIED_CUSTOMER_RE.test(text);
}

export function buildImpliedCustomerContextBlock(
  resolution: ImpliedCustomerResolution,
): string | null {
  if (resolution.status === "resolved") {
    const source =
      resolution.source === "group"
        ? "last customer who spoke in the group thread"
        : resolution.source === "booking"
          ? "only upcoming job on the book"
          : "conversation focus";
    return [
      "## Implied customer",
      `${resolution.name} (${source}).`,
      "The provider used a pronoun. Use this full name on draft_invoice, send_invoice, and relays.",
      "Do not ask for the customer's name.",
    ].join("\n");
  }
  if (resolution.status === "confirm") {
    return `## Implied customer\n${resolution.message}`;
  }
  return null;
}

export async function findLastCustomerGroupHomeowner(
  tenantId: string,
): Promise<{ actorId: string; displayName: string } | null> {
  const row = await prisma.message.findFirst({
    where: {
      direction: "inbound",
      conversation: { tenantId, mode: "customer_group", active: true },
      authorActor: { kind: "homeowner" },
    },
    orderBy: { createdAt: "desc" },
    select: {
      authorActor: {
        select: { id: true, kind: true, firstName: true, lastName: true, email: true, phoneE164: true },
      },
    },
  });
  const actor = row?.authorActor;
  if (!actor) return null;
  const displayName = formatActorDisplayName(actor).displayName;
  if (!displayName || displayName === "Unknown") return null;
  return { actorId: actor.id, displayName };
}

async function uniqueUpcomingCustomerName(tenantId: string): Promise<string | null> {
  const timezone = await getProviderTimezone(tenantId);
  const bookings = await providerData.getUpcomingBookings(tenantId, new Date(), 14, timezone);
  const names = [
    ...new Set(
      bookings
        .map((b) => [b.customerFirstName, b.customerLastName].filter(Boolean).join(" ").trim())
        .filter((name) => name.length > 0),
    ),
  ];
  return names.length === 1 ? names[0]! : null;
}

function confirmMessage(names: string[]): string {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length === 1) {
    return `Do you mean ${unique[0]}? Say yes or their name if I have the wrong person.`;
  }
  if (unique.length > 1) {
    return `Which customer, ${unique.join(" or ")}?`;
  }
  return "Which customer is this for?";
}

/**
 * Turn a pronoun or blank into a customer name, or a confirm/unknown prompt.
 * A real name is passed through so hydrate/lookup can run as today.
 */
export async function resolveImpliedCustomerName(opts: {
  tenantId: string;
  conversationId: string;
  customerName: string | null | undefined;
  active?: ProviderActiveCustomerContext | null;
  focus?: ConversationCustomerFocus | null;
}): Promise<ImpliedCustomerResolution> {
  const raw = opts.customerName?.trim() ?? "";
  if (raw && !isDeicticOnly(raw) && !isBarePronoun(raw)) {
    return { status: "named", name: raw };
  }

  const focus =
    opts.focus !== undefined
      ? opts.focus
      : await loadConversationCustomerFocus(opts.conversationId, opts.tenantId);
  if (focus?.contactDisplayName) {
    return { status: "resolved", name: focus.contactDisplayName, source: "focus" };
  }

  const group = await findLastCustomerGroupHomeowner(opts.tenantId);
  if (group) {
    return { status: "resolved", name: group.displayName, source: "group" };
  }

  const bookingName = await uniqueUpcomingCustomerName(opts.tenantId);
  if (bookingName) {
    return { status: "resolved", name: bookingName, source: "booking" };
  }

  if (opts.active?.contactDisplayName) {
    return {
      status: "confirm",
      message: confirmMessage([opts.active.contactDisplayName]),
      names: [opts.active.contactDisplayName],
    };
  }

  return {
    status: "unknown",
    message: confirmMessage([]),
  };
}
