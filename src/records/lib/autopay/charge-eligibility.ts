import "server-only";

import type { ProviderTier } from "@/records/db/client";

import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import { prisma } from "@/records/lib/prisma";

import { isAutopayOnForProvider } from "./rollout";

/** Inngest event that charges a plan visit invoice off-session. */
export const AUTOPAY_CHARGE_REQUESTED_EVENT = "village/autopay.charge-requested" as const;

/**
 * Metadata `purpose` on autopay PaymentIntents. The Connect webhook acts on
 * this alone: pay-link Checkout payments also carry `villageInvoiceId`, so
 * matching on the invoice id would record those twice.
 */
export const AUTOPAY_PAYMENT_PURPOSE = "invoice_autopay";

/** Stripe's minimum card charge in USD. */
const STRIPE_MIN_CHARGE_CENTS = 50;

export type AutopayIneligibleReason =
  | "autopay_off"
  | "not_available"
  | "imported_record"
  | "no_connected_account"
  | "no_stripe_customer"
  | "price_differs"
  | "below_minimum"
  | "no_card"
  | "card_expired"
  | "no_authorization";

export type AutopayCard = {
  stripePaymentMethodId: string;
  brand: string;
  last4: string;
};

export type AutopayEligibility =
  | {
      eligible: true;
      card: AutopayCard;
      stripeAccountId: string;
      stripeCustomerId: string;
    }
  | { eligible: false; reason: AutopayIneligibleReason };

export type AutopayEligibilityInput = {
  provider: {
    id: string;
    tier: ProviderTier;
    planSource: string | null;
    stripeConnectId: string | null;
  };
  agreement: {
    id: string;
    autopayEnabled?: boolean | null;
    recurringPriceCents: number;
    source?: string | null;
    importBatchId?: string | null;
  };
  customer: { id: string; stripeCustomerId?: string | null };
  invoiceTotalCents: number;
  /**
   * The invoice before tax (subtotalCents), compared with the price the
   * homeowner authorized; the terms authorize that price "plus any applicable
   * tax". Village plan invoices carry no tax line today, so it equals the
   * total; defaults to the total when a caller has no subtotal.
   */
  invoicePreTaxCents?: number;
  now?: Date;
};

/** A card is good through the last day of its expiry month. */
function isCardExpired(expMonth: number, expYear: number, now: Date): boolean {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return expYear < year || (expYear === year && expMonth < month);
}

/**
 * Whether a plan visit invoice is charged to the saved card instead of getting
 * a pay link. Anything short of every check passing falls back to today's
 * pay-link flow unchanged, so a "no" here is never an error.
 *
 * The price check is strict on purpose: the homeowner authorized one
 * per-visit price (stored on the consent), and the terms say a visit at a
 * different price gets a pay link. A first visit priced apart from the
 * recurring price is one of those, and so is every visit after a price
 * change until the homeowner agrees to the new price.
 */
export async function checkAutopayEligibility(
  input: AutopayEligibilityInput,
): Promise<AutopayEligibility> {
  const { provider, agreement, customer } = input;
  if (!agreement.autopayEnabled) return { eligible: false, reason: "autopay_off" };
  if (!isAutopayOnForProvider(provider)) return { eligible: false, reason: "not_available" };
  if (isImportedRecord(agreement)) return { eligible: false, reason: "imported_record" };
  if (!provider.stripeConnectId) return { eligible: false, reason: "no_connected_account" };
  if (!customer.stripeCustomerId) return { eligible: false, reason: "no_stripe_customer" };
  if (input.invoiceTotalCents < STRIPE_MIN_CHARGE_CENTS) {
    return { eligible: false, reason: "below_minimum" };
  }

  const [card, authorization] = await Promise.all([
    prisma.customerPaymentMethod.findFirst({
      where: {
        customerId: customer.id,
        providerProfileId: provider.id,
        isDefault: true,
        status: "active",
      },
      orderBy: { updatedAt: "desc" },
      select: {
        stripePaymentMethodId: true,
        brand: true,
        last4: true,
        expMonth: true,
        expYear: true,
      },
    }),
    // The consent record is the dispute evidence: no accepted, unrevoked
    // authorization for this plan, no charge. A consent without a plan (its
    // plan was deleted) never covers another plan.
    prisma.paymentAuthorization.findFirst({
      where: {
        customerId: customer.id,
        providerProfileId: provider.id,
        acceptedAt: { not: null },
        revokedAt: null,
        // A renewal yes at a new price replaces the plan's older consent; only
        // the current one counts.
        replacedAt: null,
        serviceAgreementId: agreement.id,
      },
      // The newest consent is the price the homeowner agreed to last.
      orderBy: { acceptedAt: "desc" },
      select: { id: true, authorizedPriceCents: true },
    }),
  ]);
  if (!card) return { eligible: false, reason: "no_card" };
  if (isCardExpired(card.expMonth, card.expYear, input.now ?? new Date())) {
    return { eligible: false, reason: "card_expired" };
  }
  if (!authorization) return { eligible: false, reason: "no_authorization" };
  // Charge only the price the homeowner authorized. A price change on the plan
  // (owner edit or renewal) sends pay links until a new consent at the new
  // price exists.
  const authorizedCents =
    // Fallback for consents saved before authorized_price_cents existed: they store no price, so compare with the plan's price, which
    // is what the check used before. Autopay was behind its flag until then, so
    // only pre-pilot test consents take this path; every new consent stores one.
    authorization.authorizedPriceCents ?? agreement.recurringPriceCents;
  if ((input.invoicePreTaxCents ?? input.invoiceTotalCents) !== authorizedCents) {
    return { eligible: false, reason: "price_differs" };
  }

  return {
    eligible: true,
    card: {
      stripePaymentMethodId: card.stripePaymentMethodId,
      brand: card.brand,
      last4: card.last4,
    },
    stripeAccountId: provider.stripeConnectId,
    stripeCustomerId: customer.stripeCustomerId,
  };
}
