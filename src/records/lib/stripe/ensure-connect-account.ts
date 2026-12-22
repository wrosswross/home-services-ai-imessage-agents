import "server-only";

import type { ConnectedAccount } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { stripeClient } from "@/records/lib/stripe";
import { deriveStatementDescriptor } from "@/records/lib/stripe/statement-descriptor";

export type EnsureConnectAccountResult =
  | { ok: true; accountId: string; connectedAccount: ConnectedAccount }
  | { ok: false; status: number; error: string };

/**
 * The provider's Stripe account, created on first use. Billing (Lite / Pro)
 * rides on it as the customer, so an owner can pay Village without ever
 * finishing payout onboarding. Prefilled from Village so it needs no form.
 */
export async function ensureConnectAccount(
  userId: string,
  overrides: { displayName?: string; email?: string } = {},
): Promise<EnsureConnectAccountResult> {
  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      providerProfile: { select: { id: true, businessName: true } },
    },
  });

  if (!dbUser) {
    return { ok: false, status: 404, error: "User not found." };
  }

  // Prefill from Village so setup can start with one tap and no form.
  const displayName =
    overrides.displayName ||
    dbUser.providerProfile?.businessName?.trim() ||
    `${dbUser.firstName ?? ""} ${dbUser.lastName ?? ""}`.trim();
  const email = overrides.email || dbUser.email;

  if (!displayName || !email) {
    return { ok: false, status: 400, error: "displayName and email are required." };
  }

  const existing = await prisma.connectedAccount.findUnique({
    where: { userId },
  });

  let accountId = existing?.stripeAccountId;

  if (!accountId) {
    // Default the card-statement descriptor to the business name so charges are
    // recognizable to homeowners; omit it when we can't build a Stripe-valid one.
    const statementDescriptor = deriveStatementDescriptor(displayName);

    const account = await stripeClient.v2.core.accounts.create({
      display_name: displayName,
      contact_email: email,
      identity: { country: "us" },
      dashboard: "full",
      defaults: {
        responsibilities: {
          fees_collector: "stripe",
          losses_collector: "stripe",
        },
      },
      configuration: {
        customer: {},
        merchant: {
          capabilities: { card_payments: { requested: true } },
          ...(statementDescriptor
            ? { statement_descriptor: { descriptor: statementDescriptor } }
            : {}),
        },
      },
    });
    accountId = account.id;
  }

  const connectedAccount = await prisma.connectedAccount.upsert({
    where: { userId },
    update: {
      stripeAccountId: accountId,
      displayName,
      email,
    },
    create: {
      userId,
      stripeAccountId: accountId,
      displayName,
      email,
    },
  });

  await prisma.providerProfile.updateMany({
    where: { userId },
    data: { stripeConnectId: accountId },
  });

  return { ok: true, accountId, connectedAccount };
}
