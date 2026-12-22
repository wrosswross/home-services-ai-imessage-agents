/** What the QuickBooks screen reads from GET /api/quickbooks/connection (client-safe types). */

export type QuickBooksState =
  | "not_connected"
  | "confirm"
  | "connected"
  | "reconnect"
  | "different_company";

export type QuickBooksAccountChoice = { id: string; name: string };

export type QuickBooksView = {
  state: QuickBooksState;
  companyName: string | null;
  /** YYYY-MM-DD. */
  syncFrom: string | null;
  depositAccount: QuickBooksAccountChoice | null;
  incomeAccount: QuickBooksAccountChoice | null;
  connectedAt: string | null;
  /** When it stopped (disconnected, or the refresh was refused). */
  stoppedAt: string | null;
  /** The company picked on Intuit's page while another one was sending (different_company). */
  pendingCompanyName: string | null;
  /** Customers waiting for the owner to pick among two or more QuickBooks matches. */
  customersToCheck: number;
};

/** One QuickBooks customer the owner can pick. */
export type QuickBooksCandidate = {
  id: string;
  name: string;
  email: string | null;
  city: string | null;
};

/** A Village customer with two or more possible QuickBooks matches. */
export type QuickBooksCustomerToCheck = {
  customerId: string;
  name: string;
  phone: string | null;
  email: string | null;
  candidates: QuickBooksCandidate[];
};

/** GET /api/quickbooks/connection/preview: the first-sync counts on Ready to send. */
export type QuickBooksPreview = {
  customers: {
    total: number;
    found: number;
    created: number;
    toCheck: QuickBooksCustomerToCheck[];
  };
  services: { total: number; found: number; created: number };
};

/** GET /api/quickbooks/connection/accounts. */
export type QuickBooksAccountsResponse = {
  banks: QuickBooksAccountChoice[];
  income: QuickBooksAccountChoice[];
  picks: { deposit: QuickBooksAccountChoice | null; income: QuickBooksAccountChoice | null };
  /** Today in the business's time zone, YYYY-MM-DD: the latest send-from date. */
  today: string;
};

/**
 * GET /api/quickbooks/connection/summary: the connected QuickBooks screen's
 * summary card and the Ledger line. Village reads
 * nothing back from QuickBooks for it: every number is what Village sent.
 */
export type QuickBooksSummary =
  | { connected: false }
  | {
      connected: true;
      /** ISO instant of the last finished run; null before the first one ends. */
      lastSyncedAt: string | null;
      /** ISO instant the owner tapped Start sending (the first sync). */
      firstSyncAt: string | null;
      /** Open quickbooks_sync Needs You items. Null when Needs You didn't answer. */
      needsYou: { count: number; taskId: string | null } | null;
      month: QuickBooksMonthTotals;
    };

/** This month so far in the business's time zone, Village's side of the tie-out. */
export type QuickBooksMonthTotals = {
  /** The 1st of the month, YYYY-MM-DD. */
  start: string;
  /** Collected in Village: paid invoices, total plus tip, less refunds (revenue.ts). */
  collectedCents: number;
  collectedPayments: number;
  collectedRefunds: number;
  /** Payments Village sent to QuickBooks for those invoices, less refunds it sent. */
  sentCents: number;
  sentPayments: number;
  sentRefunds: number;
};

/** One row on Accounts and items: a role Village uses and what it points to in QuickBooks. */
export type QuickBooksMappingRole =
  | "sync_from"
  | "deposit"
  | "income"
  | "tips"
  | "stripe_fees"
  | "village_fees"
  | "undeposited_funds"
  | "refunds_clearing"
  | "disputes"
  | "card_payments_to_check"
  | "stripe_balance_clearing"
  | "refund_item";

/** Which list the shared sheet offers for a role. */
export type QuickBooksChoiceGroup = "bank" | "income" | "expense" | "current_asset" | "item";

export type QuickBooksMappingRow = {
  role: QuickBooksMappingRole;
  /** The QuickBooks name (or the send-from date key); null: not set yet. */
  value: string | null;
  /** The id it points to, so the sheet opens on it. */
  id: string | null;
  /** What the sheet offers, or null (shown, never changed: send-from, Undeposited Funds). */
  group: QuickBooksChoiceGroup | null;
};

/** GET /api/quickbooks/connection/mappings. Items come separately, when the Refunds row opens. */
export type QuickBooksMappingsResponse = {
  rows: QuickBooksMappingRow[];
  choices: Record<Exclude<QuickBooksChoiceGroup, "item">, QuickBooksAccountChoice[]>;
  /** Today in the business's time zone, YYYY-MM-DD: the latest send-from date. */
  today: string;
};

/** PATCH /api/quickbooks/connection/mappings. A sync_from change is always refused (409). */
export type QuickBooksMappingChange =
  | { role: "sync_from"; syncFrom: string }
  | { role: Exclude<QuickBooksMappingRole, "sync_from" | "undeposited_funds">; id: string };

export type SyncFromChoice = {
  key: string;
  kind: "startOfMonth" | "lastMonth" | "thisYear";
};

/**
 * The send-from shortcuts drawn on the board: the 1st of this month (the
 * default), the 1st of last month and Jan 1. Duplicates collapse (in January
 * "This year" is the same day as "Start of this month").
 */
export function syncFromChoices(today: string): SyncFromChoice[] {
  const y = Number.parseInt(today.slice(0, 4), 10);
  const m = Number.parseInt(today.slice(5, 7), 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  const last = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const choices: SyncFromChoice[] = [
    { key: `${y}-${pad(m)}-01`, kind: "startOfMonth" },
    { key: `${last.y}-${pad(last.m)}-01`, kind: "lastMonth" },
    { key: `${y}-01-01`, kind: "thisYear" },
  ];
  const seen = new Set<string>();
  return choices.filter((choice) => (seen.has(choice.key) ? false : (seen.add(choice.key), true)));
}
