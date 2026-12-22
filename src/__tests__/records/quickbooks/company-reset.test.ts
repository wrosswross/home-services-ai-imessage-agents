// @vitest-environment node

import { Prisma } from "@/records/db/client";
import { describe, expect, it } from "vitest";

import { COMPANY_SCOPED_RESET } from "@/records/lib/quickbooks/company-reset";

describe("COMPANY_SCOPED_RESET", () => {
  it("clears the special items and payment methods, which belong to one company", () => {
    expect(COMPANY_SCOPED_RESET).toMatchObject({
      tipItemId: null,
      discountItemId: null,
      otherServicesItemId: null,
      companyCountry: null,
      // The Refunds item and the deposit accounts.
      refundItemId: null,
      stripeFeesAccountId: null,
      villageFeesAccountId: null,
      refundsClearingAccountId: null,
      disputesAccountId: null,
      cardPaymentsToCheckAccountId: null,
      stripeBalanceClearingAccountId: null,
      paymentMethodIds: Prisma.DbNull,
    });
  });
});
