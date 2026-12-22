import { Prisma } from "@/records/db/client";

/** Picks and progress that only hold for one company; cleared when the company changes. */
export const COMPANY_SCOPED_RESET = {
  syncStartedAt: null,
  lastSyncedAt: null,
  depositAccountId: null,
  depositAccountName: null,
  incomeAccountId: null,
  incomeAccountName: null,
  stripeFeesAccountId: null,
  villageFeesAccountId: null,
  refundsClearingAccountId: null,
  disputesAccountId: null,
  cardPaymentsToCheckAccountId: null,
  stripeBalanceClearingAccountId: null,
  tipItemId: null,
  discountItemId: null,
  otherServicesItemId: null,
  // Read again for the new company (with its name, or by the invoice pass).
  companyCountry: null,
  refundItemId: null,
  // PaymentMethod ids are per company: "1" in the old one can be another
  // method (or nothing) in the new one.
  paymentMethodIds: Prisma.DbNull,
} as const;
