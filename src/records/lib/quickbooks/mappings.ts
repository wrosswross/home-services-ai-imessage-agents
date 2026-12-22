import type {
  QuickBooksAccountChoice,
  QuickBooksChoiceGroup,
  QuickBooksMappingRole,
  QuickBooksMappingRow,
  QuickBooksMappingsResponse,
} from "@/records/lib/quickbooks/view-types";

/**
 * Accounts and items: every mapping Village uses and the
 * QuickBooks record it points to. Pure: the route reads QuickBooks once and
 * this turns the answer into rows and the lists the shared sheet offers.
 *
 * A change here only steers what Village sends next. Nothing already in
 * QuickBooks is moved (the "move past records too" step on the board waits).
 */

/** An account as QuickBooks lists it, active or not (a mapping can point at an inactive one). */
export type MappingAccount = {
  id: string;
  name: string;
  accountType: string;
  accountSubType: string | null;
  active: boolean;
};

/** One of Village's own items (Tip, Refunds) as QuickBooks has it. */
export type MappingItem = {
  id: string;
  name: string;
  syncToken: string;
  incomeAccountId: string | null;
  incomeAccountName: string | null;
};

/** The connection columns the rows read. */
export type MappingConnection = {
  syncFrom: string | null;
  depositAccountId: string | null;
  depositAccountName: string | null;
  incomeAccountId: string | null;
  incomeAccountName: string | null;
  stripeFeesAccountId: string | null;
  villageFeesAccountId: string | null;
  refundsClearingAccountId: string | null;
  disputesAccountId: string | null;
  cardPaymentsToCheckAccountId: string | null;
  stripeBalanceClearingAccountId: string | null;
  tipItemId: string | null;
  refundItemId: string | null;
};

/** The roles kept as one account id column on the connection. */
export const ACCOUNT_COLUMNS = {
  stripe_fees: "stripeFeesAccountId",
  village_fees: "villageFeesAccountId",
  refunds_clearing: "refundsClearingAccountId",
  disputes: "disputesAccountId",
  card_payments_to_check: "cardPaymentsToCheckAccountId",
  stripe_balance_clearing: "stripeBalanceClearingAccountId",
} as const satisfies Partial<Record<QuickBooksMappingRole, keyof MappingConnection>>;

export type AccountColumnRole = keyof typeof ACCOUNT_COLUMNS;

/**
 * Which list each role picks from. Two have none and are shown, never
 * changed: the send-from date, fixed at Start sending (records are chosen by
 * it alone, so moving it would strand or skip records), and Undeposited
 * Funds, where QuickBooks puts every payment on its own (Village sends no
 * deposit-to account).
 */
export const ROLE_GROUP: Record<QuickBooksMappingRole, QuickBooksMappingRow["group"]> = {
  sync_from: null,
  deposit: "bank",
  income: "income",
  tips: "income",
  stripe_fees: "expense",
  village_fees: "expense",
  undeposited_funds: null,
  refunds_clearing: "current_asset",
  disputes: "expense",
  card_payments_to_check: "current_asset",
  stripe_balance_clearing: "current_asset",
  refund_item: "item",
};

/** Screen order: the settings screen's list, then the deposit accounts. */
export const ROLE_ORDER: readonly QuickBooksMappingRole[] = [
  "sync_from",
  "deposit",
  "income",
  "tips",
  "stripe_fees",
  "village_fees",
  "undeposited_funds",
  "refunds_clearing",
  "disputes",
  "card_payments_to_check",
  "stripe_balance_clearing",
  "refund_item",
];

const UNDEPOSITED_SUBTYPE = "UndepositedFunds";

/** The list an account belongs to, or null when no role can use it. */
export function accountGroup(
  account: Pick<MappingAccount, "accountType" | "accountSubType">,
): Exclude<QuickBooksChoiceGroup, "item"> | null {
  switch (account.accountType) {
    case "Bank":
      return "bank";
    case "Income":
      return "income";
    case "Expense":
    case "Other Expense":
      return "expense";
    case "Other Current Asset":
      // Undeposited Funds is QuickBooks' own; clearing roles never point there.
      return account.accountSubType === UNDEPOSITED_SUBTYPE ? null : "current_asset";
    default:
      return null;
  }
}

const byName = (a: QuickBooksAccountChoice, b: QuickBooksAccountChoice) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" });

/** Active accounts by list, sorted by name. */
export function accountChoices(
  accounts: readonly MappingAccount[],
): QuickBooksMappingsResponse["choices"] {
  const choices: QuickBooksMappingsResponse["choices"] = {
    bank: [],
    income: [],
    expense: [],
    current_asset: [],
  };
  for (const account of accounts) {
    if (!account.active) continue;
    const group = accountGroup(account);
    if (group) choices[group].push({ id: account.id, name: account.name });
  }
  for (const list of Object.values(choices)) list.sort(byName);
  return choices;
}

/** The active account with this id in the role's list, or null. */
export function findChoice(
  accounts: readonly MappingAccount[],
  group: Exclude<QuickBooksChoiceGroup, "item">,
  id: string,
): MappingAccount | null {
  return (
    accounts.find(
      (account) => account.id === id && account.active && accountGroup(account) === group,
    ) ?? null
  );
}

export function buildMappingRows(input: {
  connection: MappingConnection;
  accounts: readonly MappingAccount[];
  tipItem: MappingItem | null;
  refundItem: MappingItem | null;
}): QuickBooksMappingRow[] {
  const { connection: c, accounts } = input;
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  // An id QuickBooks no longer lists still points somewhere: show what we last knew.
  const account = (id: string | null, saved: string | null = null) => ({
    id,
    value: id ? (names.get(id) ?? saved) : null,
  });
  const undeposited = accounts.find((row) => row.accountSubType === UNDEPOSITED_SUBTYPE);

  const values: Record<QuickBooksMappingRole, { id: string | null; value: string | null }> = {
    sync_from: { id: c.syncFrom, value: c.syncFrom },
    deposit: account(c.depositAccountId, c.depositAccountName),
    income: account(c.incomeAccountId, c.incomeAccountName),
    tips: input.tipItem
      ? {
          id: input.tipItem.incomeAccountId,
          value:
            (input.tipItem.incomeAccountId && names.get(input.tipItem.incomeAccountId)) ||
            input.tipItem.incomeAccountName,
        }
      : { id: null, value: null },
    stripe_fees: account(c.stripeFeesAccountId),
    village_fees: account(c.villageFeesAccountId),
    undeposited_funds: { id: undeposited?.id ?? null, value: undeposited?.name ?? null },
    refunds_clearing: account(c.refundsClearingAccountId),
    disputes: account(c.disputesAccountId),
    card_payments_to_check: account(c.cardPaymentsToCheckAccountId),
    stripe_balance_clearing: account(c.stripeBalanceClearingAccountId),
    refund_item: input.refundItem
      ? { id: input.refundItem.id, value: input.refundItem.name }
      : { id: c.refundItemId, value: null },
  };

  return ROLE_ORDER.map((role) => {
    let group = ROLE_GROUP[role];
    // The Tip item is Village's to make the first time an invoice has a tip;
    // until it exists there is no item to point anywhere.
    if (role === "tips" && !input.tipItem) group = null;
    return { role, ...values[role], group };
  });
}
