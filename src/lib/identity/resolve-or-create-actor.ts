// Resolve the comms Actor for a customer we already know about from Village's
// side (a booking/quote/invoice customer_profile, a CRM public.customers row,
// or a name/phone/email match against comms.actors); creating one when none
// exists yet.
//
// This is the missing link for relay_to_customer's CRM/known-contact lookup
// path: `lookupCustomer`'s CRM fallback (public.customers) and its actors
// fallback (comms.actors with no linked_user_id) both return customers with
// no `userId`, even though they have a phone or email on file. Previously
// relay_to_customer required `userId` to find an Actor via `linkedUserId` and
// gave up otherwise ("Could not identify that customer in the system."),
// silently dropping reminders/relays to known contacts who simply never
// created a Village account. Resolving (or minting) the Actor by phone/email
// closes that gap so dispatchToCustomer/getCustomerReachability can find or
// cold-start the right conversation thread.

import { prisma } from "@/lib/prisma";
import { tryNormalizePhone } from "@/lib/identity/normalize";

export type ResolveOrCreateActorInput = {
  userId?: string | null;
  phone?: string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
};

/**
 * Find the Actor for a known customer, preferring (in order): an Actor
 * already linked to their Village account, an Actor with a matching phone,
 * then an Actor with a matching email. If none exists but we have a phone or
 * email on file, mint a new `homeowner` Actor so the caller can dispatch to
 * (and thread into) a real conversation instead of failing outright.
 */
export async function resolveOrCreateCustomerActor(
  input: ResolveOrCreateActorInput,
): Promise<{ id: string } | null> {
  if (input.userId) {
    const linked = await prisma.actor.findFirst({
      where: { linkedUserId: input.userId },
      select: { id: true },
    });
    if (linked) return linked;
  }

  const normalizedPhone = input.phone ? tryNormalizePhone(input.phone) : null;
  if (normalizedPhone) {
    return prisma.actor.upsert({
      where: { phoneE164: normalizedPhone },
      update: {},
      create: {
        kind: "homeowner",
        phoneE164: normalizedPhone,
        firstName: input.firstName ?? undefined,
        lastName: input.lastName ?? undefined,
        linkedUserId: input.userId ?? undefined,
        intakeVersion: 1,
      },
      select: { id: true },
    });
  }

  const normalizedEmail = input.email?.trim().toLowerCase() || null;
  if (normalizedEmail) {
    return prisma.actor.upsert({
      where: { email: normalizedEmail },
      update: {},
      create: {
        kind: "homeowner",
        email: normalizedEmail,
        firstName: input.firstName ?? undefined,
        lastName: input.lastName ?? undefined,
        linkedUserId: input.userId ?? undefined,
        intakeVersion: 1,
      },
      select: { id: true },
    });
  }

  return null;
}
