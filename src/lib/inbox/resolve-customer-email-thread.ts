import type { ConversationCustomerFocus } from "@/lib/inbox/conversation-customer-focus";
import type { ProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { resolveRelayCustomer } from "@/lib/inbox/resolve-relay-customer";
import { prisma } from "@/lib/prisma";

export type ResolvedCustomerEmailThread = {
  threadId: string;
  customerActorId: string;
  customerDisplayName: string;
  subject: string | null;
};

export type ResolveCustomerEmailThreadResult =
  | { ok: true; thread: ResolvedCustomerEmailThread }
  | { ok: false; message: string };

type ResolveCustomerEmailThreadInput = {
  tenantId: string;
  conversationId?: string;
  customerIdentifier?: string;
  activeCustomer: ProviderActiveCustomerContext | null;
  focus: ConversationCustomerFocus | null;
};

async function loadEmailThread(
  tenantId: string,
  threadId: string,
): Promise<ResolvedCustomerEmailThread | null> {
  const thread = await prisma.conversation.findFirst({
    where: {
      id: threadId,
      tenantId,
      active: true,
      primaryChannel: "email",
      mode: { in: ["homeowner_dm", "customer_group"] },
    },
    select: {
      id: true,
      subject: true,
      participants: {
        where: { removedAt: null, role: "homeowner" },
        take: 1,
        select: {
          actorId: true,
          actor: {
            select: { firstName: true, lastName: true },
          },
        },
      },
    },
  });

  if (!thread) return null;

  const customerParticipant = thread.participants[0];
  if (!customerParticipant) return null;

  const customerDisplayName =
    [customerParticipant.actor.firstName, customerParticipant.actor.lastName]
      .filter(Boolean)
      .join(" ") || "Customer";

  return {
    threadId: thread.id,
    customerActorId: customerParticipant.actorId,
    customerDisplayName,
    subject: thread.subject,
  };
}

async function findLatestEmailThreadForActor(
  tenantId: string,
  customerActorId: string,
): Promise<ResolvedCustomerEmailThread | null> {
  const thread = await prisma.conversation.findFirst({
    where: {
      tenantId,
      active: true,
      primaryChannel: "email",
      mode: { in: ["homeowner_dm", "customer_group"] },
      participants: {
        some: {
          actorId: customerActorId,
          removedAt: null,
        },
      },
    },
    orderBy: [{ lastInboundAt: "desc" }, { updatedAt: "desc" }],
    select: {
      id: true,
      subject: true,
      participants: {
        where: { actorId: customerActorId, removedAt: null },
        take: 1,
        select: {
          actorId: true,
          actor: {
            select: { firstName: true, lastName: true },
          },
        },
      },
    },
  });

  if (!thread) return null;

  const customerParticipant = thread.participants[0];
  const customerDisplayName = customerParticipant
    ? [customerParticipant.actor.firstName, customerParticipant.actor.lastName]
        .filter(Boolean)
        .join(" ") || "Customer"
    : "Customer";

  return {
    threadId: thread.id,
    customerActorId,
    customerDisplayName,
    subject: thread.subject,
  };
}

/** Resolve a tenant-scoped customer email thread from explicit id or customer context. */
export async function resolveCustomerEmailThread(
  input: ResolveCustomerEmailThreadInput,
): Promise<ResolveCustomerEmailThreadResult> {
  if (input.conversationId) {
    const thread = await loadEmailThread(input.tenantId, input.conversationId);
    if (!thread) {
      return {
        ok: false,
        message:
          "That conversation is not an active customer email thread for your account.",
      };
    }
    return { ok: true, thread };
  }

  if (
    input.activeCustomer &&
    input.activeCustomer.channel === "email" &&
    !input.customerIdentifier
  ) {
    const thread = await loadEmailThread(
      input.tenantId,
      input.activeCustomer.referencedConversationId,
    );
    if (thread) {
      return { ok: true, thread };
    }
  }

  const identifier = input.customerIdentifier?.trim();
  if (identifier) {
    const resolution = await resolveRelayCustomer({
      tenantId: input.tenantId,
      customerIdentifier: identifier,
      active: input.activeCustomer,
      focus: input.focus,
    });

    if (resolution.kind === "needs_clarification") {
      return { ok: false, message: resolution.message };
    }

    if (resolution.kind === "lookup_ambiguous") {
      const list = resolution.customers
        .map((customer, index) => {
          const name = [customer.firstName, customer.lastName]
            .filter(Boolean)
            .join(" ");
          return `${index + 1}. ${name || "Unknown"}`;
        })
        .join("\n");
      return {
        ok: false,
        message: `Found ${resolution.customers.length} matches, which customer?\n${list}`,
      };
    }

    if (resolution.kind === "not_found") {
      return {
        ok: false,
        message: input.activeCustomer
          ? `No customer found matching "${identifier}". Recent Needs You thread: ${input.activeCustomer.contactDisplayName}.`
          : `No customer found matching "${identifier}".`,
      };
    }

    let customerActorId: string;
    let customerDisplayName: string;

    if (resolution.kind === "active") {
      if (resolution.active.channel !== "email") {
        return {
          ok: false,
          message: `${resolution.active.contactDisplayName} is on SMS, not email. Use relay_to_customer instead.`,
        };
      }
      const thread = await loadEmailThread(
        input.tenantId,
        resolution.active.referencedConversationId,
      );
      if (!thread) {
        return {
          ok: false,
          message: "Could not load that customer's email thread.",
        };
      }
      return { ok: true, thread };
    }

    if (resolution.kind === "focus") {
      customerActorId = resolution.focus.customerActorId;
      customerDisplayName = resolution.focus.contactDisplayName;
    } else {
      if (!resolution.customer.userId) {
        return {
          ok: false,
          message: `${resolution.customer.firstName ?? "That customer"} doesn't have a linked profile yet.`,
        };
      }
      const actor = await prisma.actor.findFirst({
        where: { linkedUserId: resolution.customer.userId, kind: "homeowner" },
        select: { id: true },
      });
      if (!actor) {
        return {
          ok: false,
          message: `${resolution.customer.firstName ?? "That customer"} hasn't messaged Village on email yet.`,
        };
      }
      customerActorId = actor.id;
      customerDisplayName =
        [resolution.customer.firstName, resolution.customer.lastName]
          .filter(Boolean)
          .join(" ") || "Customer";
    }

    const thread = await findLatestEmailThreadForActor(
      input.tenantId,
      customerActorId,
    );
    if (!thread) {
      return {
        ok: false,
        message: `${customerDisplayName} doesn't have an email thread with Village yet.`,
      };
    }
    return { ok: true, thread };
  }

  if (input.activeCustomer?.channel === "email") {
    const thread = await loadEmailThread(
      input.tenantId,
      input.activeCustomer.referencedConversationId,
    );
    if (thread) {
      return { ok: true, thread };
    }
  }

  return {
    ok: false,
    message:
      "Which customer's email thread? Say their name or refer to the Needs You thread above.",
  };
}
