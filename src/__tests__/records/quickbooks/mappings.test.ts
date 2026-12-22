import { describe, expect, it } from "vitest";

import {
  accountChoices,
  accountGroup,
  buildMappingRows,
  findChoice,
  ROLE_ORDER,
  type MappingAccount,
  type MappingConnection,
} from "@/records/lib/quickbooks/mappings";

const acct = (
  id: string,
  name: string,
  accountType: string,
  accountSubType: string | null = null,
  active = true,
): MappingAccount => ({ id, name, accountType, accountSubType, active });

const accounts: MappingAccount[] = [
  acct("35", "Truist Checking", "Bank", "Checking"),
  acct("36", "PNC Business Checking", "Bank", "Checking", false),
  acct("79", "Services", "Income", "ServiceFeeIncome"),
  acct("80", "Tips", "Income"),
  acct("90", "Stripe fees", "Expense", "BankCharges"),
  acct("91", "Village fees", "Expense", "BankCharges"),
  acct("92", "Disputed payments", "Expense", "BadDebts"),
  acct("93", "Misc", "Other Expense"),
  acct("4", "Undeposited Funds", "Other Current Asset", "UndepositedFunds"),
  acct("95", "Refunds clearing", "Other Current Asset", "OtherCurrentAssets"),
  acct("99", "Owner draws", "Equity"),
];

const connection: MappingConnection = {
  syncFrom: "2026-11-01",
  depositAccountId: "35",
  depositAccountName: "Truist Checking (old name)",
  incomeAccountId: "79",
  incomeAccountName: "Services",
  stripeFeesAccountId: "90",
  villageFeesAccountId: "91",
  refundsClearingAccountId: "95",
  disputesAccountId: null,
  cardPaymentsToCheckAccountId: null,
  stripeBalanceClearingAccountId: null,
  tipItemId: "12",
  refundItemId: null,
};

describe("accountGroup", () => {
  it("puts each account type in the list a role picks from", () => {
    expect(accountGroup(acct("1", "a", "Bank"))).toBe("bank");
    expect(accountGroup(acct("1", "a", "Income"))).toBe("income");
    expect(accountGroup(acct("1", "a", "Expense"))).toBe("expense");
    expect(accountGroup(acct("1", "a", "Other Expense"))).toBe("expense");
    expect(accountGroup(acct("1", "a", "Other Current Asset", "OtherCurrentAssets"))).toBe(
      "current_asset",
    );
    expect(accountGroup(acct("1", "a", "Other Current Asset", "UndepositedFunds"))).toBeNull();
    expect(accountGroup(acct("1", "a", "Equity"))).toBeNull();
  });
});

describe("accountChoices", () => {
  it("lists active accounts by name, never Undeposited Funds or an inactive one", () => {
    const choices = accountChoices(accounts);
    expect(choices.bank).toEqual([{ id: "35", name: "Truist Checking" }]);
    expect(choices.expense.map((c) => c.name)).toEqual([
      "Disputed payments",
      "Misc",
      "Stripe fees",
      "Village fees",
    ]);
    expect(choices.current_asset).toEqual([{ id: "95", name: "Refunds clearing" }]);
  });

  it("finds a pick only in its own list", () => {
    expect(findChoice(accounts, "expense", "90")?.name).toBe("Stripe fees");
    expect(findChoice(accounts, "bank", "90")).toBeNull();
    expect(findChoice(accounts, "bank", "36")).toBeNull();
    expect(findChoice(accounts, "current_asset", "4")).toBeNull();
  });
});

describe("buildMappingRows", () => {
  const rows = buildMappingRows({
    connection,
    accounts,
    tipItem: {
      id: "12",
      name: "Tip",
      syncToken: "0",
      incomeAccountId: "80",
      incomeAccountName: "Tips",
    },
    refundItem: null,
  });
  const row = (role: string) => rows.find((r) => r.role === role)!;

  it("has one row per mapping, in the board's order", () => {
    expect(rows.map((r) => r.role)).toEqual(ROLE_ORDER);
  });

  it("shows QuickBooks' current names for the ids Village keeps", () => {
    expect(row("sync_from")).toEqual({
      role: "sync_from",
      value: "2026-11-01",
      id: "2026-11-01",
      // Fixed once sending starts: shown, never changed.
      group: null,
    });
    expect(row("deposit")).toMatchObject({ value: "Truist Checking", id: "35", group: "bank" });
    expect(row("tips")).toMatchObject({ value: "Tips", id: "80", group: "income" });
    expect(row("stripe_fees")).toMatchObject({ value: "Stripe fees", group: "expense" });
    expect(row("refunds_clearing")).toMatchObject({ value: "Refunds clearing" });
  });

  it("says not set yet for accounts Village hasn't made, and keeps them pickable", () => {
    expect(row("disputes")).toMatchObject({ value: null, id: null, group: "expense" });
    expect(row("card_payments_to_check")).toMatchObject({ value: null, group: "current_asset" });
    expect(row("refund_item")).toMatchObject({ value: null, group: "item" });
  });

  it("shows Undeposited Funds read-only", () => {
    expect(row("undeposited_funds")).toEqual({
      role: "undeposited_funds",
      value: "Undeposited Funds",
      id: "4",
      group: null,
    });
  });

  it("falls back to the saved name when QuickBooks no longer lists an account", () => {
    const gone = buildMappingRows({
      connection,
      accounts: accounts.filter((a) => a.id !== "35"),
      tipItem: null,
      refundItem: null,
    });
    expect(gone.find((r) => r.role === "deposit")?.value).toBe("Truist Checking (old name)");
    // No Tip item yet: nothing to point anywhere.
    expect(gone.find((r) => r.role === "tips")).toMatchObject({ value: null, group: null });
  });
});
